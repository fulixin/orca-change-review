# Change Review 0.2.2 发布说明

作者 Cody · [MIT](LICENSE) · 版本标签 `v0.2.2`

## 更新内容

- 自动追加规则默认关闭。可在「变更审查」面板确认开启本次监听，关闭监听不影响人工审查。插件重启后需再次开启。
- 移除机器专属 Bot 名单。每次开启先登记可识别的已有 Bot，再向新发现且在册的本机 Bot 的 SOUL.md 追加规则。关闭不会移除已写入的规则。
- 支持目录安装和预期的 Gitee 安装身份。旧实例与新实例共享审查队列和登记记录。请先停用旧实例，逐项核对旧 Bot 中的 local.change-review 引用，新版不会覆盖已有规则。

## 从 Gitee 安装

在 [Gitee 仓库](https://gitee.com/fuxiaoxin89/orca-change-review) 核对版本标签后，使用完整 Git 地址安装。

```sh
orca plugin install 'https://gitee.com/fuxiaoxin89/orca-change-review.git#v0.2.2' --json
```

授权前请核对来源、版本、发布者 fuxiaoxin89 和 trusted-worker 权限。安装后预期插件身份为 `fuxiaoxin89.change-review`。若身份不符，请先停止操作。安装、迁移和手动开启监听的步骤见 [README](README.md)。
