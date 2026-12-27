# GitScope

把一次 Git 提交做成一份可以离线打开的源码地图。选一个文件看它引用了谁，选一个函数看谁调用了它。每条线都能点回代码。

![WaveLink 的模块导入指向包入口，函数调用则指向 baseband.py 中的定义](docs/calls.svg)

## 一条导入，两个去处

[WaveLink 的回环示例](https://github.com/Whispertgx/wavelink/blob/adcd1c7141778af58028c62c6677c42c1e7397f3/examples/noiseless_loopback.py#L4-L13) 在第 4 行从 `wavelink` 导入 `ofdm_modulate`，第 11 行用它生成采样数据。如果只沿着导入语句走，第一站是 [包入口](https://github.com/Whispertgx/wavelink/blob/adcd1c7141778af58028c62c6677c42c1e7397f3/src/wavelink/__init__.py#L3)。真正做计算的函数在 [baseband.py 第 34 行](https://github.com/Whispertgx/wavelink/blob/adcd1c7141778af58028c62c6677c42c1e7397f3/src/wavelink/baseband.py#L34)。

GitScope v0.3 把这两条路径分开显示。「文件引用」保留包入口，「函数调用」沿着显式转导出找到定义。上图把两个视图放到了一起。

## 在本机试一遍

需要 Git、Node.js 22+ 和 npm。分析含 `.py` 的仓库还需要 Python 3.10+，只用标准库，无需安装被分析项目的依赖。

```sh
git clone https://github.com/Whispertgx/GitScope.git
cd GitScope
npm ci --ignore-scripts
node src/cli.js .
```

用浏览器打开 **`dist/index.html`**。这份报告分析的是 GitScope 自己。

- 选 Python，按 `/` 搜索 `Index.import_item` 并回车。左边的两个方法分别处理 `import` 和 `from … import …`。点右边的 `Index.position` 看它怎样记录行列。
- 切回 JavaScript，搜索 `analyze`。点 `linkCalls` 看调用位置，点 ↗ 继续到 [calls.js](src/calls.js)，用 ← 回到上一步。
- 在图中央点函数名看定义。勾选「显示测试文件」可以把测试里的调用也纳入图中。

要复现上面的 WaveLink 示例，可以在 GitScope 目录中运行以下命令。已有本地仓库时，直接把它的路径传给最后一条命令。

```sh
git clone https://github.com/Whispertgx/wavelink.git ../wavelink
node src/cli.js ../wavelink .
```

刷新报告，选 `noiseless_loopback.py`。打开「导入」，点 `ofdm_modulate` 定位到第 4 行第 39 列。再切到「函数调用」，选 `main`，点右侧的 `ofdm_modulate` 查看第 11 行的调用。上图对应 WaveLink 提交 `adcd1c7`，其他版本的行号可能不同。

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

## 数据与测试

- 只读取 [Git HEAD 快照](src/repository.js)，不执行目标代码。未提交的修改、未跟踪文件和符号链接不参与分析。使用 UTF-8 源文件。
- 默认调用 `python3`，Windows 上调用 `python`。需要指定解释器时可设置环境变量 `GITSCOPE_PYTHON`。纯前端仓库无需 Python。
- 跳过常见依赖、虚拟环境和构建目录、二进制文件、压缩版 .min.js 及超过 512 KiB 的文件。单仓库最多读取 1,500 个候选文件、合计 8 MiB。解析和路径提示见「索引说明」。
- **报告包含完整源码**，分享前请检查权限。每次生成都会覆盖当前目录下的 `dist/index.html`，该目录默认不进 Git。
- `npm test` 运行测试，使用临时仓库，不依赖 WaveLink 或 FieldLab。若上一级目录有 FieldLab，可用 `npm run demo` 同时查看 FieldLab 和 GitScope。
