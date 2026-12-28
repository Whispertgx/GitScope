# GitScope

**[打开在线 Demo](https://whispertgx.github.io/GitScope/)**　·　[对比三个仓库](https://whispertgx.github.io/GitScope/explore.html?view=compare)　·　[本地使用](#在本机试一遍)

GitScope 把一个或多个本地 Git 仓库做成一份离线 HTML 报告。你可以从一条依赖查到具体的导入语句，回到旧提交看它何时出现，也可以在改动函数前查找值得重跑的测试。

### 在浏览器里试一遍

| 项目                                                                                           | 从这里开始                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [GitScope](https://whispertgx.github.io/GitScope/explore.html?repo=gitscope&view=architecture) | [改动 `collectCalls` 会影响谁？](https://whispertgx.github.io/GitScope/explore.html?repo=gitscope&view=impact&file=src/calls.js&fn=collectCalls) 在结果里搜 `cli.js`，查看从源码解析到命令行入口的调用链。 |
| [FieldLab](https://whispertgx.github.io/GitScope/explore.html?repo=fieldlab&view=architecture) | [为什么 `decode` 只有 34 行，圈复杂度却是 28？](https://whispertgx.github.io/GitScope/explore.html?repo=fieldlab&view=quality&file=project.js&fn=decode) 点第 24 行，看一条条件语句贡献了几个判断。        |
| [WaveLink](https://whispertgx.github.io/GitScope/explore.html?repo=wavelink&view=architecture) | [从 4 个源码文件到 89 个，依赖怎么变？](https://whispertgx.github.io/GitScope/explore.html?repo=wavelink&view=evolution) 选两次提交，点开各自的架构图。                                                    |

首页按 `/` 搜索文件或函数。输入 `wavelink ofdm_modulate`，按回车跳到 Python 定义。复制地址栏中的链接就可以把这个位置发给别人。点左上角 GitScope 返回索引。

![WaveLink 在 adcd1c7 及之前的 28 次主线提交，文件依赖从 3 条增长到 346 条](docs/evolution.svg)

上图截取到 `adcd1c7`。在线版还包括之后 4 次提交，终点 [`c1da039`](https://github.com/Whispertgx/wavelink/commit/c1da039816b0e5e307eb53b489dcac9e575d94a2) 有 359 条文件依赖、597 处引用。

## 在本机试一遍

需要 Git、Node.js 22+ 和 npm。分析含 `.py` 的仓库还需要 Python 3.10+，只用标准库，无需安装被分析项目的依赖。

```sh
git clone https://github.com/Whispertgx/GitScope.git
cd GitScope
npm ci --ignore-scripts
node src/cli.js .
```

用浏览器打开 **`dist/index.html`**。第一份报告分析的是 GitScope 自己。

## 加入架构图，GitScope 多了哪几条依赖？

在「对比演化」里打开「架构演化」，起点选 [`8554531`](https://github.com/Whispertgx/GitScope/commit/85545313cedff4932bd5d0c0531dfce9cf0a5f27)，终点选 [`696bed1`](https://github.com/Whispertgx/GitScope/commit/696bed1680a985afc3a7f9b95a0c098df94cec11)。这是 GitScope 从 v0.6 到 v0.7 的改动。

打开「包含测试」时，源码文件从 19 个增至 21 个，文件依赖从 21 条增至 25 条。点新增依赖的「终点 1 处」，能看到四条都来自 [`architecture.test.js`](tests/architecture.test.js)。关掉测试，两端就都是 8 条依赖。新界面在哪里接入的？点「查看区间代码差异」，选 `src/cli.js`，就能看到生成报告时拼接脚本的那一行。

趋势图中每根柱子代表一次提交，颜色较亮的区间是当前选择。点柱子选终点，按住 Shift 点击选起点。点下方的指标可切换统计项，点「起点架构图」或「终点架构图」查看当时的目录、文件和引用位置。可以导出趋势 SVG，或导出包含各次提交指标和区间依赖变化的 JSON。

## 把两个仓库放在一起看

在 GitScope 目录下运行以下命令。已有仓库时，直接传入本地路径即可。

```sh
git clone https://github.com/Whispertgx/FieldLab.git ../FieldLab
git clone https://github.com/Whispertgx/wavelink.git ../wavelink
node src/cli.js . ../FieldLab ../wavelink
```

刷新报告，打开「对比演化」里的「仓库对比」。下表对应在线示例的两个固定版本，包含测试文件。

| 仓库                                                                                                         | 源码文件 | 文件依赖 | 引用位置 | 平均出度 | 被最多文件引用            |
| ------------------------------------------------------------------------------------------------------------ | -------: | -------: | -------: | -------: | ------------------------- |
| [FieldLab · `a4e34f8`](https://github.com/Whispertgx/FieldLab/tree/a4e34f88126e6b26c2556901e89a97958a23ac66) |       28 |       45 |       49 |     1.61 | `solver.js` · 11 个文件   |
| [WaveLink · `c1da039`](https://github.com/Whispertgx/wavelink/tree/c1da039816b0e5e307eb53b489dcac9e575d94a2) |       89 |      359 |      597 |     4.03 | `receiver.py` · 42 个文件 |

点表格中的路径能打开源码。文件依赖按有方向的文件对去重，平均出度等于依赖数除以文件数。一个 Python 文件从同一模块导入四个名字，会留下四处引用，只增加一条依赖。两种语言的导入习惯不同，直接拿引用数给项目排质量高低容易误判。

点 WaveLink 列的「看演化」，从 [`ffdd565`](https://github.com/Whispertgx/wavelink/commit/ffdd565291ca52e3c74e6d0a3dd1b697ac1ed1d5) 到 `adcd1c7` 就是页首的图。起点只有 4 个源码文件和 3 条文件依赖，点开当时的架构图，仍然能从 `tests/ → src/` 找到 [第 3 行的四个导入项](https://github.com/Whispertgx/wavelink/blob/ffdd565291ca52e3c74e6d0a3dd1b697ac1ed1d5/tests/test_baseband.py#L3)。

### 旧版本怎样重建

- [历史索引](src/evolution.js) 从 HEAD 沿第一父提交反向还原每棵文件树，复用相同版本的文件内容。即使导入语句没改，也会按当时存在的文件重新定位目标。不会检出旧版本或执行仓库代码。
- [依赖变化](ui/evolution.js) 比较两个端点。新增、移除、引用次数变化和仅改名分开列出。改名沿用 Git 识别的记录，删除后重新创建的同名文件会分开追踪。中途新增又移除的依赖可以通过缩短区间查找。
- 跨目录引用按顶层目录分组，根目录下的文件归在一起。取消「包含测试」会同时移除测试文件和与它们有关的引用。横向对比取各仓库自己的 HEAD，历史区间只在同一仓库内选择。
- 每个仓库另有 6 MiB 的历史架构索引预算，优先保留近期版本。缺少历史源码、解析进程未完成或超限的快照会留空，无法选择。个别语法错误或未定位路径会提示，依赖统计可能偏低。`--history 0` 仍可对比多个仓库的当前版本。

## 580 处引用，为什么只有 6 条连线？

![WaveLink 的目录依赖图，实验和测试都引用了 src，工具目录没有跨目录引用](docs/architecture.svg)

上图由 GitScope v0.7 的「架构图」直接导出。[WaveLink 的这个版本](https://github.com/Whispertgx/wavelink/tree/adcd1c7141778af58028c62c6677c42c1e7397f3) 有 80 个已索引文件。把它们按顶层目录收起来，426 处跨目录引用合并成 6 条有向连线，另有 154 处留在目录内部。点 `experiments/` 就能看到其中的 106 处。

在在线报告中选择 WaveLink，打开「架构演化」，把终点调到 `adcd1c7`，再点「终点架构图」。也可以在本地分析这个提交，试着追一条线。

1. 点 `experiments/ → src/` 上的 **203**。箭头指向依赖项，数字表示源码位置数。点 [`acquisition_ber.py` 第 11 行](https://github.com/Whispertgx/wavelink/blob/adcd1c7141778af58028c62c6677c42c1e7397f3/experiments/acquisition_ber.py#L11)，就能核对这条导入。
2. 回到图里，按 `/` 搜索 `baseband.py`，回车展开它所在的目录。点「只看相邻」查看它引用了谁、又被谁引用。想单看业务代码，返回全图后取消勾选「包含测试」。
3. 拖动节点整理连线，滚轮缩放，按 `0` 让整张图回到画布内。「导出 SVG」保留当前筛选、布局和高亮，导出整张图，适合放进 README。

[架构图](ui/architecture.js) 只画能静态定位的引用。比如 GitScope 的 [命令行入口](src/cli.js) 在生成报告时读取并拼接界面脚本，这些文件即使没有连线，也会在浏览器里一起运行。两个目录互相引用时，可以展开到文件，再到「代码质量」核对是否存在循环依赖。

## 改了 `collectCalls`，为什么要看命令行入口？

![GitScope 自己的两条文件影响路径和六层函数调用链](docs/impact.svg)

[`collectCalls`](src/calls.js) 从 JavaScript 和 TypeScript 源码中提取调用位置。命令行入口 [`cli.js`](src/cli.js) 没有直接用它，但生成报告要先扫描仓库、解析文件，最终会走到这个函数。

1. 在「源码地图」按 `/` 搜索 `collectCalls`，点函数名，再点「函数影响」。
2. 在影响结果里搜 `cli.js`，点「顶层」。从 `collectCalls` 反向追到命令行入口要走六层。第三层有两处 `read`，分别处理 [HTML 内联脚本](src/analyze.js#L132) 和 [独立脚本](src/analyze.js#L139)。点任意一行查看原文。
3. 清空搜索，点「测试」，检查哪些测试代码经过这条调用链。也可以把层级限制在前两层，先看最近的调用方。

换成文件视角试一次。在「提交历史」搜 [`65362af`](https://github.com/Whispertgx/GitScope/commit/65362afe30dcf8142ded20f00f4ce3e74e4bc98b)，选中提交后点「分析变更影响」。这次改动只涉及 `src/calls.js`。选 `src/cli.js`，第三层可以切换两条等长的路径。[历史索引](src/history.js#L1) 用到了 `analyze.js` 的文件类型判断，[仓库扫描器](src/repository.js#L5) 则用它解析源码。两个文件都被命令行入口引用。

选好结果后，点「在架构图中查看」。从编号 **0** 的改动起点开始，逆着箭头读，就能依次找到受影响的调用方。文件路径默认在全图中高亮，勾选「只看路径」可以隐藏其他文件。函数路径会把同一个文件里的连续调用逐个画出来，所以这条路径比文件路径多了三层。

### 怎样读影响范围

- **起点**可以是文件、函数、一次提交，或两个提交之间有净变化的文件。提交历史里选了单文件追踪时，分析范围也会限定到该文件。
- **距离**按最短路径计算。直接引用或调用算一层，第二层起算间接。遇到循环不会把起点算回来。多个起点共用一张图，每个结果只出现一次。
- **测试**是全部结果的子集。函数模式下，同一个测试文件可能有多个调用方。点「导出完整 JSON」可以拿到去重后的 `testFiles`、起点、每层的上一步和源码位置。搜索和层级筛选只改变页面列表。
- **历史变更**沿 Git 的改名记录映射到当前 HEAD，再用当前版本的文件图分析。展开起点可查看跳过的已删除文件和未索引文件。历史快照的依赖关系可能和现在不同。
- **边界**包括动态加载、未定位调用和运行时分派。静态路径只能说明存在依赖，无法保证某次执行一定经过它。测试名单用于安排回归顺序，不能替代完整测试。

[影响分析实现](ui/impact.js) 对反向引用图或调用图做多源广度优先搜索，保存所有等长的前驱和对应位置。查询耗时随节点数和关系数线性增长，选中结果后才展开路径。[测试用例](tests/impact.test.js) 覆盖循环、同名函数、多起点、文件重建和 Python 包转导出。

## 34 行代码里有多少个判断？

![FieldLab 的 decode 函数，圈复杂度 28。点开后可逐行核对分支](docs/quality.svg)

在 [FieldLab 的 `project.js`](https://github.com/Whispertgx/FieldLab/blob/a4e34f88126e6b26c2556901e89a97958a23ac66/project.js#L23-L56) 里，`decode` 负责读入实验文件。它只有 34 行，圈复杂度却是 28。看第 24 行就能理解其中两个判断。

```js
if (typeof text !== 'string' || text.length > limit) throw Error('实验文件上限为 1 MiB。')
```

`if` 决定是否抛错，`||` 决定要不要继续检查长度。第 45 行的 `map` 回调则有自己的分支，只计入回调本身。

按[多仓库示例](#把两个仓库放在一起看)生成报告后，选择 FieldLab，打开「代码质量」。点 `decode` 查看 27 个判断如何分布在源码里，点行号回到对应的判断。图中使用的是 FieldLab 的 `a4e34f8`，其他版本的结果可能不同。

如果打算先补一组回归测试，可以再看「频繁改动」。这次 `decode` 没出现在里面，因为 `project.js` 只在一次提交中出现过。相比之下，[`app.js` 里的 `edit`](https://github.com/Whispertgx/FieldLab/blob/a4e34f88126e6b26c2556901e89a97958a23ac66/app.js#L167-L188) 圈复杂度为 22，所在文件改过 4 次。点「文件历史」就能逐次核对哪些改动涉及 `edit`。

### 复杂度和修改频率怎么算

| 指标       | 统计范围                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 圈复杂度   | 函数入口记 1。分支、条件表达式、循环、异常处理分支和短路运算各加 1。方法、匿名回调和内层函数单独计算，跳过模块顶层。                       |
| 行数       | 从函数定义首行到末行，含首尾、空行、注释和内层函数。可单独筛选超过 60 行的函数。                                                           |
| 文件改动   | 收录范围内触及当前文件的主线提交数，含创建和改名。「频繁改动」同时要求圈复杂度超过 10，且所在文件至少改过 3 次。关闭历史时该列显示为 `—`。 |
| 循环依赖组 | 用 [Tarjan 算法](ui/quality.js) 把沿引用能互相到达的文件归为一组，保留组内每一处引用。一个组可能有多个环。                                 |

[JS 和 TS](src/calls.js) 统计非默认 `case`、`catch`、逻辑运算及其短路赋值，按右操作数定位短路判断。可选链和参数默认值不加分。[Python](src/python.py) 还统计推导式中的循环和筛选、`match` 的具体模式和守卫，跳过单独的通配和捕获模式。两种语言都按语法树估算，复杂度高的函数值得多看一眼，具体怎么改要结合用途。

质量页默认排除测试文件，勾选「包含测试文件」会重算分布和依赖组。引用图包含已定位的类型引用和动态导入，解析缺失可能漏掉环。静态引用成环也可能在运行时正常工作。

## 「导入」标签页是什么时候加的？

![GitScope 从 v0.2 到 v0.3 的 12 次提交，选中 ui/viewer.js 加入导入标签页的改动](docs/history.svg)

打开「提交历史」，按 `/` 搜索 `ui/viewer.js`。点 [`15fe007`](https://github.com/Whispertgx/GitScope/commit/15fe007a93684b0999b0a695686186b86aca4b46)，看改动后的第 39 行。标签列表里多了一个 `imports`，对应源码地图中的「导入」。点「展开上下文」能看到旁边的语言筛选逻辑。

再把终点选为 `55ad485`，起点选为 `15ca423`，从变更文件里选 `ui/viewer.js`。这就是上图的范围。[从 v0.2 到 v0.3](https://github.com/Whispertgx/GitScope/compare/15ca4235c003717fe49b12be450350d9295ba82a...55ad485291bee7677888703041d050160d8d4cd1) 一共改了 12 个文件，其中这个文件增加 95 行，删除 26 行。可以用 Git 核对。

```sh
git diff --numstat 15ca423 55ad485 -- ui/viewer.js
```

点「查看当前源码」回到 HEAD。反过来，在源码地图里点「文件历史」，可以只看改过这个文件的提交。

### 历史怎么算

- 默认从 HEAD 沿第一父提交回看 100 次。合并提交只与第一父提交比较。浅克隆缺少父提交时，边界处不计算增删行数。
- 柱形图按提交先后排列，每根柱子代表一次提交。顶部累计全仓库的增删行数，包含文档和测试。二进制文件只计文件变更。搜索按标题、作者、日期、路径或提交号过滤列表。
- 文件列表按修改次数排序。Git 识别出的改名会接续原来的记录，删除后重新创建的同名文件分开追踪。
- 单次提交的数字取自 Git。跨版本对比看两个端点之间的净变化，期间改过又还原的内容会消失。浏览器按最长公共子序列对齐文本，遇到大段改写会提示整段替换。行数可能与 Git 的算法略有差异。

```sh
node src/cli.js --history 250 .   # 最多 500 次
node src/cli.js --history 0 .     # 只生成 HEAD 源码地图
```

**分享前请检查报告。** 默认包含源码、旧版本中已删除的内容、文件名、作者姓名和提交标题。关闭历史后仍包含当前源码。每次生成会覆盖 `dist/index.html`，该目录默认不进 Git。

## 浏览当前源码

- 选 Python，按 `/` 搜索 `Index.import_item` 并回车。左边的两个方法分别处理 `import` 和 `from … import …`。点右边的 `Index.position` 看它怎样记录行列。
- 切回 JavaScript，搜索 `analyze`。点 `linkCalls` 看调用位置，点 ↗ 继续到 [calls.js](src/calls.js)，用 ← 回到上一步。
- 在图中央点函数名看定义。勾选「显示测试文件」可以把测试里的调用也纳入图中。

## 一条导入，两个去处

![WaveLink 的模块导入指向包入口，函数调用则指向 baseband.py 中的定义](docs/calls.svg)

[WaveLink 的回环示例](https://github.com/Whispertgx/wavelink/blob/adcd1c7141778af58028c62c6677c42c1e7397f3/examples/noiseless_loopback.py#L4-L13) 在第 4 行从 `wavelink` 导入 `ofdm_modulate`，第 11 行用它生成采样数据。如果只沿着导入语句走，第一站是 [包入口](https://github.com/Whispertgx/wavelink/blob/adcd1c7141778af58028c62c6677c42c1e7397f3/src/wavelink/__init__.py#L3)。真正做计算的函数在 [baseband.py 第 34 行](https://github.com/Whispertgx/wavelink/blob/adcd1c7141778af58028c62c6677c42c1e7397f3/src/wavelink/baseband.py#L34)。

「文件引用」保留包入口，「函数调用」沿着显式转导出找到定义。上图把两个视图放到了一起。

在[多仓库报告](#把两个仓库放在一起看)中切到 WaveLink，选 `noiseless_loopback.py`。打开「导入」，点 `ofdm_modulate` 定位到第 4 行第 39 列。再切到「函数调用」，选 `main`，点右侧的 `ofdm_modulate` 查看第 11 行的调用。上图对应 WaveLink 提交 `adcd1c7`，其他版本的行号可能不同。

## 怎么读图

| 视图     | 能查到什么                                                                       |
| -------- | -------------------------------------------------------------------------------- |
| 文件引用 | 仓库内的直接依赖。Python 按导入项计数，一行导入四个名字会保留四个位置。          |
| 导入     | 当前 Python 文件的导入项、别名和模块路径。点一行看原文，点 ↗ 打开本地模块。     |
| 函数调用 | 直接调用方和被调用方。同一对函数之间的多次调用共用一条线，点行列号可以逐处切换。 |
| 未定位   | 内置函数、外部库和无法确定目标的调用。保留源码位置，便于自己判断。               |

图里统计的是源码位置。循环里的调用只记一次。行和列从 1 开始，列按浏览器的 UTF-16 单元计算。识别到 GitHub 的 `origin` 时，源码面板会链接到这次提交的对应行。

## 解析范围

[Python 分析器](src/python.py) 用 `ast` 收集作用域、导入和定义，再解析调用。它识别仓库根目录和 `src/` 下的模块、相对导入、别名、包入口、显式转导出、嵌套函数、异步函数、类方法和可追溯的实例。模块重名或绑定被重复改写时会保留不确定性。动态导入、通配导入展开、继承分派、装饰器改写及自定义模块搜索路径不在本版范围内。解析语法以本机 Python 版本为准。

[网页与脚本分析器](src/analyze.js) 使用 Babel 和 parse5 读取 JS、TS、JSX、TSX 和 HTML。支持常见 ES 模块、CommonJS、Worker 和内联脚本。Worker 路径按声明文件所在目录估算。构建别名、运行时拼接的路径和 CSS 内部依赖没有展开。

## 在线版怎么更新

[Pages 工作流](.github/workflows/pages.yml) 在 `main` 更新时运行测试并构建站点。GitScope 分析触发构建的那次提交，FieldLab 和 WaveLink 固定在表中的提交。更新示例需要同步修改工作流和[发布清单](src/pages.js)中的版本号。

首页只包含趋势、文件名和函数索引。打开项目后，浏览器从本站读取对应的 JSON 快照，跨仓库对比会加载其余快照。每个项目最多收录 150 次主线提交。公开版将提交作者显示为仓库内的编号，仍保留公开源码、历史版本和提交标题。站点没有上传入口，也不需要 GitHub 登录。

本地预览需要上表所列版本的完整克隆。输出目录须为空，普通离线报告不会一同发布。

```sh
npm run pages -- ../FieldLab ../wavelink dist/site
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist/site
```

打开 [本地预览](http://127.0.0.1:8000/)。分析自己的项目用前面的 `node src/cli.js` 即可，单文件报告仍可直接离线打开。

## 数据与测试

- 源码地图读取 [HEAD 快照](src/repository.js)，[历史索引](src/history.js) 读取本地提交。分析时不执行目标代码。未提交的修改、未跟踪文件和符号链接不参与分析。使用 UTF-8 源文件。
- 默认调用 `python3`，Windows 上调用 `python`。需要指定解释器时可设置环境变量 `GITSCOPE_PYTHON`。纯前端仓库无需 Python。
- 跳过常见依赖、虚拟环境和构建目录、二进制文件、压缩版 .min.js 及超过 512 KiB 的文件。单仓库最多读取 1,500 个候选文件、合计 8 MiB。解析和路径提示见「索引说明」。
- 每个仓库最多收录 20,000 条文件变更。历史正文支持上述源码和 Markdown，按 Git 对象去重，优先收录近期版本，单文件上限 512 KiB，合计 6 MiB。未收录正文的文件仍可查单次提交统计。差异区最多预览 4,000 行。
- `npm test` 运行测试，使用临时仓库，不依赖 WaveLink 或 FieldLab。若上一级目录有 FieldLab，可用 `npm run demo` 同时查看 FieldLab 和 GitScope。
