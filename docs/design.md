---
type: ADR
title: zigdoc v2 — TS(argc) 外壳 + 运行时编译的 wasm 核心
description: >
  把 Zig 写的 zigdoc 重写为 Bun/argc CLI：doc.wasm（上游 Autodoc Walk + 查询胶水）
  与 cfg.wasm（std.Build.Configuration 解析）都由用户本机 zig 运行时编译；
  输出按"agent 写代码时需要什么"重做。记录背景、定稿决策 D1–D9 与实现对照。
status: accepted
generated:
  by: claude-code/claude-opus-5-5
  at: 2026-12-02
---

# zigdoc v2 设计（ADR）

## 背景

- zigdoc 查询 Zig std 与 build.zig 依赖模块的符号文档，给 coding agent 用。v1 是约 3.5k 行 Zig。
- Zig 0.17.1 实测：std 查询可用；`--dump-imports`（解析 build.zig 依赖）硬卡 0.16
  报 `UnsupportedZigVersion`；仓库自身 build.zig 在 0.17 编译失败（`b.args` 被移除）。
- 0.17 构建系统重写：原 build runner 拆为 `lib/compiler/configurer.zig`（运行用户
  build.zig，把 `std.Build.Configuration` 二进制序列化）+ maker 进程。
- v1 的 `src/Walk.zig`/`src/Decl.zig` 是官方 Autodoc（`lib/zig/docs/wasm/{Walk,Decl}.zig`）
  的 fork，与上游 diff 很小，却要每个版本 rebase。
- v1 每次查询 walk 全部 std（563 个 .zig、18 MB），原生约 1.9 s。

## 目标

1. Zig 新版本发布时 zigdoc 不改或小改，改动面可预测。
2. 发行轻：沿用 argc 标准发布（`bun build --target=bun` 单文件 bundle，release 资产装到
   `~/.local/bin`），不发布预编译 wasm。
3. CLI 外壳 argc 化：`@schema` / `@skill`，agent-first。

## 分层

| 层            | 内容                                                                                                | 来源                            | 升级成本                 |
| ------------- | --------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------ |
| L0 上游       | `docs/wasm/Walk.zig`、`Decl.zig`、`std.zig.Ast`、std 源码                                           | 用户本机 `zig env` 的 `lib_dir` | 0（天然同版本）          |
| L1 查询胶水   | `core/doc.zig`：wasm exports，基于 Walk pub API 解析符号、枚举成员、提取签名/doc/doctest，手写 JSON | 文本内联进 bundle               | 随 std/Walk API 改名小改 |
| L2 build 适配 | `core/cfg.zig`：`std.Build.Configuration.load` → 模块名 → 根文件 + imports JSON                     | 文本内联进 bundle               | 构建系统大改时改一个文件 |
| L3 TS/argc    | 命令、`zig env`、按需读源码喂 wasm、渲染、wasm 编译与缓存、init/skill install                       | bundle                          | 稳定，只依赖 JSON 契约   |

## 使用者视角：agent 用 zigdoc 时真正在问什么

agent 的 Zig 知识来自训练数据，必然落后于用户本机 Zig。打开 zigdoc 几乎总是为了：

1. **我记得的 API 还在吗，现在叫什么、在哪？**（`std.fs.File.stdout` → `std.Io.File.stdout`）
2. **这个类型怎么用**：怎么构造、怎么销毁、有哪些方法、字段能不能直接访问？
3. **这个函数的精确签名和约束**（谁拥有内存、要不要传 allocator、会失效哪些指针）。

最终产物是一段能编过的代码。目标是 ≤2 跳拿到能写代码的信息；猜错名字不应多付一跳。

## v1 输出的问题（0.17.1 实测）

| #   | 问题                              | 例子                                                                                                                             | 后果                                 |
| --- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| P1  | type function 不跟进返回的 struct | `std.ArrayList` 只显示 `return array_list.Aligned(T, null)`；`std.array_list.Aligned` 丢了字段 `items`/`capacity` 和常量 `empty` | 怎么初始化/怎么读内容缺失，多 1–2 跳 |
| P2  | 成员路径不穿透 type function      | `std.ArrayList.append` → Symbol not found                                                                                        | 最常见查询直接失败                   |
| P3  | not found 只给模板化"可能原因"    | `std.fs.File.stdout`                                                                                                             | 版本迁移场景零帮助                   |
| P4  | 体量失控                          | `std.array_list.Aligned` 24 KB；`std.json` 铺开整篇 RFC 随笔                                                                     | 吃上下文                             |
| P5  | 格式冗余                          | 每个成员 `name (ln:N):` / `sig:` / `type:` 三层键；重复 doc 四遍                                                                 | token 浪费                           |
| P6  | 无效提示                          | `hint: use cx ...`；自指 alias                                                                                                   | 噪声、误导                           |
| P7  | 缺用法示例                        | std 有 ~509 个 doctest                                                                                                           | 示例是写对代码最快的路径             |
| P8  | 没有按名搜索                      | 只能精确 FQN                                                                                                                     | 不知道路径时无从下手                 |

## 输出原则

- **用 Zig 语法说话**：成员渲染成声明骨架（像 `.d.ts`）；跟进链本身也写成 Zig：
  `fn ArrayList(comptime T: type) type { return array_list.Aligned(T, null); }`。
- **概览/细节两档**：类型视图 = 骨架 + 每个成员首句 doc；成员视图 = 完整签名 + 全部 doc + doctest。
- **永远跟到"可用的东西"**：alias 和 type function 自动跟进到返回的容器并展示字段/常量/方法。
- **失败即导航**：not found 给最深成功前缀、全库同名符号、近似名。
- **只保留能行动的信息**：头部一次 `zig 版本 · 绝对路径:行`；成员不逐个打行号；重复首句折叠；
  deprecated / "not intended to be called" 折叠成一行；无效 hint 删除。
- **标注行动相关分组**：`fields` / `consts` / `init / deinit` / `methods` / `functions` / `types`。
- 默认紧凑文本；`--format json` 给脚本。

## 定稿决策（2026-12-02，经 Gemini 评审 + 主线程复现）

- **D1** 架构为 TS/argc + doc.wasm + cfg.wasm，取消原生 build runner。两个 wasm 由用户本机 zig
  运行时编译（`-O ReleaseSmall`，wasm32-freestanding），缓存于
  `~/.cache/zigdoc/<zig version>/<hash>/{doc,cfg}.wasm`，hash 覆盖 glue 源码、`realpath(lib_dir)`、
  上游 `Walk.zig`/`Decl.zig` 内容、编译参数与索引格式版本；原子写入（tmp + rename），
  首次编译在 stderr 提示。两颗 wasm 分离：cfg 坏了不影响 std 查询。
- **D2** doc.wasm = 本机 `lib_dir/docs/wasm/{Walk,Decl}.zig`（不 fork、零修改）+ L1 胶水。
  胶水手写 JSON，不用 std.json / `Io.Writer.Allocating`；`@fromBackingInt` 等易变内建收拢到一处。
- **D3** 查询引导按需加载：只沿查询路径与目标成员表达式加载缺失的 `@import`；路径前缀直达回退
  （`std.a.b.X` → 试 `std/a/b.zig`）。`search` 与 not-found 建议需要全库时才全量 walk。不做 AST 持久化缓存。
- **D4** 边界防御：`add_file` 按 path 去重；alias 跟进 64 跳上限且检测回环（显式 `cycle`）；
  胶水不调用上游会无界递归的 `categorize`/`get_child`/`categorize_expr`，而是带深度预算的镜像
  实现；截断按 UTF-8 码点边界；文件尾补 `\n`；
  **绝不在持有 `*File`/`*Decl`/`*Ast` 指针时重入 `add_file`**。
- **D5** 第三方模块：`zig build --print-configuration-path`（只跑 configure）→ cfg.wasm 调
  `std.Build.Configuration.load` → 模块名 → 根文件绝对路径 + imports。路径规则同
  `Maker.zig` 的 `packagePath`/`relativePath`。已知限制：未挂到任何 Compile step 的孤立
  `b.addModule` 不出现。
- **D6** 只支持 Zig ≥ 0.17，无兼容包袱；`zig env` 解析 ZON。
- **D7** type function 跟进其 `return` 表达式到真正的容器（或被调用的另一个 type function），
  展示字段/常量/方法，并支持成员路径穿透（`std.ArrayList.append`）。
- **D8** 输出按上文原则实现；以 agent 任务（跳数 + 输出字节）为验收。
- **D9** CI：stable 阻塞 + master nightly 告警，跑 std golden 与多包 fixture。

## 实现对照（v2.0 落地时的取舍）

- **按需加载协议**（D3/D4）：exp1 原型用 `request_file` 回调在 wasm 内同步拉文件；实现改为
  "需求清单"协议——`run` 是已加载文件的纯函数，遇到未加载的 `@import` 时返回
  `{"status":"need","files":[...],"modules":[...]}`，宿主加载（不存在则 `mark_unavailable`）后
  整次重跑。wasm 内从不回调宿主，D4 的指针失效风险在协议层消除。典型查询 2–7 个文件、<30 ms。
- **虚拟路径与按模块的 import 表**：std 文件用 `std/...`（与上游 Autodoc 相同），项目模块的
  文件用 `@<module id>/<模块根目录下的相对路径>`，`@import("x.zig")` 的 `resolvePosix` 照常成立，
  同一个文件被两个模块引用时是两个文件、两张 import 表（与编译器一致）。上游 `Walk.modules`
  是全局名表，所以宿主喂文件时按所属模块的 import 表把 `@import("name")` 改写为
  `@import("name\x1f<目标 id>")`，输出时去掉后缀。查询首段没有导入方，按优先级选模块：
  根包里的导入优先，其次离 compile step 根近的；同名冲突在 `modules` 的 `conflicts` 列出。
- **cache 根与生成模块**：`.local_cache` 解析到 `ZIG_LOCAL_CACHE_DIR` 或 `<build root>/.zig-cache`，
  `.global_cache` 解析到 `zig env` 的 `global_cache_dir`。`b.addOptions` 的源码在 configure
  阶段已经写进 Configuration（Options step 的 `contents`），cfg.wasm 直接带出，作为
  `@<id>/options.zig` 查询；其他构建产物模块在 `modules` 标为 generated，查询返回
  `unavailable`。宿主启动时把相对的 `ZIG_LIB_DIR`/`ZIG_*_CACHE_DIR` 转成绝对路径再起子进程。
- **type function 跟进**（D7）：收集函数体内所有 `return`（不进嵌套函数与容器），把
  `if`/`switch` 返回值拆成分支，跳过递归调用自身的返回（`array_list.Aligned` 的
  `return Aligned(T, null)`），按 container 字面量 / 调用另一个 type function / 标识符 /
  局部常量逐层跟进，16 层上限。结果去重后只有一个容器时照常展开；有多个时返回签名加
  “returns one of N containers”与候选列表，成员穿透在各候选签名一致时取之，否则返回
  `ambiguous`（不猜分支）。成员枚举直接读容器 AST 的 members（再经 `node_decls` 取 Decl），
  不扫 `Walk.decls` 的 parent 链——后者会把 test 块里局部 struct 的成员也算进来。
- **查询语法**：一个解析器处理路径段、`@"..."` 引号标识符与分组，段按 Zig 源码拼写规范化
  （关键字与原语名加引号），以换行分隔传给 wasm；空段直接报 `bad_query`。
- **not-found 建议**：同名与相关名候选只输出能 round-trip 回同一声明（同文件同行）的路径；
  项目索引失败时 `search` 保留 std 结果并在文本与 JSON 里标出缺失原因。
- **doctest**：上游只为函数记录 doctest；实现改为在声明所在容器的成员里找同名
  `test Name {}`，类型和常量也能拿到示例。类型视图附成员中最短的一个（≤24 行）。
- **符号索引**（D3 的全库部分）：首次 `search` 或 not-found 时全量 walk std（约 0.5 s），
  按声明所在路径生成 `[fqn, 类别, 文件, 行, 单行签名, 首句 doc]`，缓存为
  `<cache>/<zig version>/<hash>/std-index.json`（约 2.8 MB）。项目模块的索引每次现建、不缓存。
- **命令面**：argc 没有默认命令，查询是 `zigdoc show <query>`（positional 保留给人类），
  另有 `search`、`modules`、`init`、`skill.install`。v1 的 `zigdoc std.X` 形式不再可用。
  `show` 的状态：found / field / missing / no_module / ambiguous / cycle / unavailable /
  bad_query，后五种与 missing 一样 exit 1。
- **init**：`build.zig.zon` 由 `zig init --minimal` 生成（fingerprint 与 `minimum_zig_version`
  来自本机 zig；fingerprint 绑定包名，所以在同名临时目录里生成后拷回）。skills 在构建时
  通过 Bun macro 内联进 bundle，`skill.install` 不再联网。skills 逐文件写入，只覆盖包内自带的
  文件、从不删除目录里的其他文件；`init` 不覆盖任何已存在的文件并在 `kept` 如实列出。

## 验收（Oracle）

用一组"agent 任务"做 golden（`test/golden/`，`src/golden.test.ts`、`src/fixture.test.ts`），
每个任务记录从零到可写代码所需的跳数和输出字节，新版必须 ≤ 旧版且信息完整：

- 用 ArrayList 存 u32 并取出 slice（需要 `.empty`、`append`、`.items`/`toOwnedSlice`、`deinit`）
- 写 stdout（旧记忆 `std.fs.File.stdout` → 新位置）
- 用 Allocating writer 拼字符串并取出结果
- json 序列化一个 struct 到 writer
- 第三方依赖模块（带 build.zig 的 fixture 项目）查一个类型

golden 只在录制它的 Zig 版本（`test/golden/ZIG_VERSION`）上逐字节比较；其它版本（master
nightly）只跑语义断言，避免 std 文案变动造成噪声，同时保留 API/解析层面的早期告警。
