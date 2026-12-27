# GitScope

把一次 Git 提交做成一份可以离线打开的源码地图。先看文件之间怎么引用，再选一个函数，沿着调用关系读到具体的那一行。

![GitScope 自己的调用图。scan 调用 analyze，analyze 又调用 extract、resolve 和 linkCalls](docs/calls.svg)

## 用 GitScope 读 GitScope

准备好 Git、Node.js 22 或更新版本和 npm，运行下面四条命令。

```sh
git clone https://github.com/Whispertgx/GitScope.git
cd GitScope
npm ci --ignore-scripts
node src/cli.js .
```

用浏览器打开 **`dist/index.html`**。按 `/` 搜索 `analyze`，回车进入调用图。默认隐藏测试文件，能看到上图中的四条线。

1. 点左边的 `scan`。在 [repository.js](src/repository.js) 里，GitScope 把读到的源码交给了 `analyze(sources)`。
2. 点右边的 `linkCalls`。下方显示 [analyze.js](src/analyze.js) 里合并结果的那一行。点节点上的 ↗，就能接着读 [calls.js](src/calls.js) 里如何查找调用目标。
3. 点中间的函数看定义。用 ← 返回上一步，或切换到「文件引用」查看整个文件的上下游。

## 同一个函数，为什么只有一条线？

在 [FieldLab 的 benchmark](https://github.com/Whispertgx/FieldLab/blob/a4e34f88126e6b26c2556901e89a97958a23ac66/engine.js#L88-L99) 里，第一次调用 `sim.advance(24)` 做预热，第二次调用 `sim.advance(steps)` 才计时。图中两处调用指向同一个方法。选中 `Simulation.advance` 后，点下方的 `L90:5` 和 `L94:7` 就能对照原文。这里的数字是行号和列号，循环里的调用也只记一个位置。

要复现这个例子，可以把 FieldLab 和 GitScope 放在同一层目录，在 GitScope 里运行以下命令。

```sh
git clone https://github.com/Whispertgx/FieldLab.git ../FieldLab
npm run demo
```

也可以把任意几个本地仓库的路径传给 `node src/cli.js ../one ../two .`，生成后从顶部切换。每次生成会覆盖当前目录的 `dist/index.html`。

## 图里的线从哪里来

| 视图     | 分析内容                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| 文件引用 | 本地 import、再导出、require、动态导入的字面量路径，以及 Worker、importScripts、HTML 脚本和样式表                         |
| 函数调用 | 作用域内的直接调用、稳定别名、具名和默认导入、命名空间、显式转导出、常见 CommonJS 写法、对象方法、this、可追溯的 new 实例 |
| 未定位   | 外部包、内置 API、参数传入的函数、动态属性和其他无法关联到定义的调用。每项都可打开原文                                    |

[分析器](src/analyze.js) 用 Babel 解析 JS、TS、JSX 和 TSX，用 parse5 读取 HTML。每段内联脚本独立分析。每个函数都有独立编号，同名函数按词法作用域区分。匿名回调里的调用归到回调本身。收集完所有文件的定义和导出后，再连接跨文件的调用。

**读图时要留意静态分析的边界。** 把函数传给 `map` 不会自动画出调用线。运行时替换方法、继承、复杂别名、通配转导出和构建配置都可能造成遗漏或误判。Worker 路径按声明文件目录估算。图中没有调用方的函数仍可能被外部代码调用。解析失败或路径缺失可在「索引说明」中查看。

## 数据与测试

- 仅读取本地 Git 的 HEAD 快照，不执行目标项目。未提交修改、未跟踪文件和符号链接不会进入报告。
- **报告包含入选文件的完整源码**，分享前请检查权限。`dist/` 默认不进 Git。报告无需服务器，只有点击 GitHub 链接才会打开外部页面。
- 跳过依赖、常见构建目录、压缩版 .min.js、二进制文件和超过 512 KiB 的文件。单仓库上限为 1,500 个候选文件、8 MiB。
- 运行 `npm test` 检查作用域、跨文件解析、循环引用、行列定位、Git 快照和 HTML 转义。测试使用临时仓库，不依赖 FieldLab。
