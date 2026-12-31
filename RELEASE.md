# Change Review 0.2.4 · 变更审查

Cody · MIT · `v0.2.4`

## 更新内容

- 「接受本段」「拒绝全部待审」「创建回滚审查」与「接受全部待审」均单击执行。文件级操作、拒绝本段和恢复中断仍需确认。
- 拒绝全部仅处理剩余待审段，不撤销已接受的修改。回滚只创建反向审查，另行接受后才恢复文件。
- 执行中和无适用项时按钮禁用。双击不会重复提交，冲突后可重新加载核对。

## 安装与升级

要求 macOS、Orca ≥ 1.4.248、/usr/bin/python3 ≥ 3.9 和默认安装路径。选择一个来源安装，先停用旧实例，避免共用队列时重复操作。

```sh
# GitHub
orca plugin install fulixin/orca-change-review@v0.2.4 --json
# Gitee
orca plugin install 'https://gitee.com/fuxiaoxin89/orca-change-review.git#v0.2.4' --json
```

遇到 approval_required 时请核实来源、版本、发布者及权限，确认信任后按 Orca 返回的指纹授权。用 `orca plugin list --environment local --json` 核实 GitHub 身份 fulixin.change-review 或 Gitee 身份 fuxiaoxin89.change-review。旧 Bot 规则中的安装路径不会自动迁移。

## 权限与限制

trusted-worker 以当前用户权限运行 Node 和 Python，可读写本机文件。审查队列以明文保存，勿纳入密钥和敏感信息。隔离副本不提供进程沙箱，多文件替换不具备系统级原子性。遇到基线冲突请先核对磁盘内容。

自动追加默认关闭。面板确认开启后，本次运行会监听本机 Bot 目录并向符合条件的新 Bot 的 SOUL.md 追加规则。首次对话可能早于写入。关闭面板不停止监听，关闭追加或重启插件后停止，已写入的规则保留。
