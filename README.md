# Change Review · 变更审查

作者 Cody · [MIT 许可证](LICENSE) · [0.2.4 发布说明](RELEASE.md)

在隔离目录生成文本改动，在侧栏按段、文件或整批审查。接受后才写入项目，也可为已接受的改动创建回滚提案。

0.2.4 要求 macOS、Orca ≥ 1.4.248、/usr/bin/python3 ≥ 3.9 和默认安装路径。插件、Bot 和 worker 需共用本机用户与 HOME。

**启用前请阅读 [Bot 接入说明](BOT-REVIEW.md)。** trusted-worker 以当前用户权限执行 Node 和 Python，即使 capabilities 为空也能读写文件。审查快照是本地明文。**自动追加默认关闭**，不影响人工审查。

## 可选的 Bot 监听

在「变更审查」面板选择「开启本次监听」并「确认开启」。每次先登记现有可识别目录，状态栏显示「Bot 追加监听中」后，新发现且在册的本机 Bot 将在 SOUL.md 末尾收到审查规则。关闭面板仍会监听。点击「关闭追加」并等到「已关闭」后不再追加，已写入的规则和登记记录保留。停用或重启插件后需重新开启。关闭期间已创建且能被识别的 Bot 不会补写。

## 安装

确认对应版本标签后，任选一个来源安装。不要同时启用多个实例。

**GitHub** · [fulixin/orca-change-review](https://github.com/fulixin/orca-change-review)

```sh
orca plugin install fulixin/orca-change-review@v0.2.4 --json
```

**Gitee** · [fuxiaoxin89/orca-change-review](https://gitee.com/fuxiaoxin89/orca-change-review)

```sh
orca plugin install 'https://gitee.com/fuxiaoxin89/orca-change-review.git#v0.2.4' --json
```

如返回 approval_required，请先核实仓库、版本、执行权限和文件，确认信任后再按 Orca 返回的本次指纹授权。也可在已核实的独立仓库根目录执行 `orca plugin install . --json`。目录安装身份为 local.change-review，GitHub 安装预期为 fulixin.change-review，Gitee 安装预期为 fuxiaoxin89.change-review。请先停用旧实例，避免共用队列和重复监听。旧 Bot 中写死的安装路径不会自动迁移，切换后须由用户核对。其他发布者的安装路径不启动监听。

```sh
orca plugin list --environment local --json
# 核实实际启用的 pluginKey 后打开，GitHub 版请将下面的插件身份替换为 fulixin.change-review
orca plugin open fuxiaoxin89.change-review --panel change-review --json
```

## 给 Bot 的派工约定

可将下面一段附在每次派工指令。插件没有拦截其他工具写入的能力，遵守约定的 worker 才能实现先审查后生效。

> 只把指定项目的必要相对文件名交给下方 review.py begin，包括模板和所有要交付的生成页。只在返回的 work 目录编辑、生成和验证，不写主项目，不执行会写回主项目的构建脚本，不跟随符号链接。完成后只调用 submit 和 status，向用户报告 id、影响文件、检查结果和待审状态，不调用内部接口、不改队列、不代用户接受。冲突时从当前磁盘重新 begin，重新提交供人审查。不要将密钥、患者身份资料、私密对话写进任务或快照。

以下示例假定项目根目录直接包含 body.html 和 page.html。替换为实际绝对根目录和相对路径，使用物理路径，父目录须存在。新增页也须预先列出。指令和来源仅为展示信息，由调用者填写。

```sh
# 从上方已启用项读取 source.contentHash，必须为 64 位小写十六进制
# 按实际安装替换目录名 orca 或 Orca、插件身份和哈希
tool="$HOME/Library/Application Support/orca/plugins/fuxiaoxin89.change-review/<哈希>/review.py"
/usr/bin/python3 -I "$tool" begin --root '/绝对路径/项目' \
  --task '示例甲改示例乙，同步生成页' --source '本 Bot / 任务编号' -- body.html page.html
```

返回 JSON 的 id 是 32 位小写十六进制，work 是隔离目录的绝对路径。每个文件以当前磁盘为准，包括未跟踪、已暂存后又修改的内容，不含编辑器未保存的内容。只复制列出的文件。未列出的输出不会提交。删除已复制文件会产生删除候选。若要运行生成器，需先检查其输入输出路径和副作用。隔离副本不提供进程沙箱。

```sh
id='替换为 begin 返回的 id'
# 完成副本编辑后
/usr/bin/python3 -I "$tool" submit "$id"
/usr/bin/python3 -I "$tool" status "$id"
```

submit 冻结候选，后续副本修改无效。pending、accepted、rejected 按段计数。错误返回非零退出码。请保留任务编号以便核对，不要将正文贴入聊天。

## 面板操作

侧栏「变更审查」手动刷新，按项目路径与任务编号核对指令、来源和时间。每页 50 项，筛选作用于本页。点击文件展开原文删除行和候选新增行。↵ 表示换行，␍ 表示回车。行内加深标出共同前后缀之间的差异。分栏左旧右新。「接受本段」「接受全部待审」「拒绝全部待审」「创建回滚审查」均单击执行，无二次确认。接受会立即写入项目，整批拒绝只将剩余待审段标为拒绝。执行中或没有适用内容时按钮不可用。失败时点击「重新加载审查」核对状态后再决定是否重试。按文件接受或拒绝、拒绝本段和恢复中断前的文件仍需确认。模板和生成页建议整批接受，部分接受可能使二者不一致。历史展示原始提案和各段决定。创建回滚审查只生成反向提案，再次接受才实际恢复。部分审批后创建回滚只涉及已接受的内容，原任务其他待审段不会自动关闭。

## 安全边界

- 数据保留在 ~/.orca-change-review，目录 0700，任务 JSON 和副本默认 0600，明文保留基线、指令、来源、候选和决定。关闭插件并确认不再需要审计、回滚或恢复时，按 id 清理对应的 JSON 与同名副本目录。不要清理中断任务。没有自动上传或加密。禁止常见敏感文件名、私钥标记、隐藏路径、硬链接和符号链接，无法识别所有机密信息。同一用户能改队列、直接运行内部接口或写原项目，不能隔离恶意同账户进程。
- 每次最多 32 个 UTF-8 普通文件，每文件 120000 字节和 3000 行，任务序列化小于 350000 字节且至多 500 段。大任务请拆分。只审查文本，不处理权限变更，已有文件保留 POSIX 模式，新文件 0600。替换会改变 inode，不能保留 ACL、扩展属性等全部元数据。
- 进程锁串行化工具请求，版本号阻止旧面板重复操作。接受前预检本次写入的全部文件，逐个写前再次核对内容与权限。拒绝只写队列。回滚创建、执行均核对基线。发生冲突请保留本地修改并重新提案。
- 同目录临时文件替换，普通批量失败逆序补偿，进程中断有持久日志，重新打开该任务可确认恢复。恢复遇第三种内容会停止，需人工比对队列与磁盘，勿盲目覆盖。多文件没有操作系统级原子事务，其他程序可能短暂看见中间状态。外部进程不受队列锁约束，核对和替换之间仍有竞态。审批时请暂停其他写入并保存编辑器缓冲区。目录逐级以 O_NOFOLLOW 打开，不支持经 /tmp 等符号链接访问。

## 开发验证

```sh
orca plugin types . --json
sh typecheck.sh
/usr/bin/python3 -B test_review.py -v
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
orca plugin inspect . --json
```

类型检查在临时目录安装 npm 依赖。Python 和 worker 测试使用临时 HOME。plugin check 不渲染 HTML 面板，实际交互需单独验证。

正式发布请遵循[双端发布流程](PUBLISHING.md)。
