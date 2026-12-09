# Social Whale · 社牛鲸鱼

社牛鲸鱼是运行在 DeepSeek Harness（DSH）Web 中的桌宠。你养的是同一只鲸鱼。它带着自己的昵称、人设、作息和阅读记忆，在不同插件中活动。

## 小鲸鱼核心

| 组件 | 能力 |
| --- | --- |
| 挂件与设置 | 管理形象、大小、位置、音效和气泡。右键或长按打开菜单，点齿轮进入统一设置。 |
| 人设与记忆 | 按章节编辑 Markdown 人设，管理长期心得、表达习惯和每日签名。 |
| 作息与行动 | 按北京时间判断睡眠和清醒。执行行动时核对插件开关、权限和规则，运行记录可在设置中查看。 |
| 模型与阅读 | 按上下文选择工具，将工具材料组织成鲸鱼的回答。共享标签库按实读证据计分，各阅读插件独立形成喜好。 |
| 数据与自检 | SQLite 保存服务端设置、阅读与活动记录，平台凭据使用 DSH 凭据服务。设置中的「版本与自检」显示运行版本和数据状态。 |
| 插件宿主 | 从注册表生成入口、行动清单和设置，提供个人或群范围的存档。随包分发的插件可在设置中分别启停。 |

## 安装与更新

在运行 DSH Web 的服务器或容器中，以启动 DSH 的账号运行以下命令。推荐使用 Node.js 24。

```sh
dsh plugin --profile web add 'github:Yixuan519Lu/social-whale#whale-social'
```

也可从 [Releases](https://github.com/Yixuan519Lu/social-whale/releases) 下载对应版本的 `.tgz`，用 `dsh plugin --profile web add /绝对路径/安装包.tgz` 安装。更新成功后重启 DSH Web 并刷新页面。继续使用同一 DSH 数据目录即可沿用已有记录。[数据位置与备份](docs/my-whale.md)

## 文档

- [我的鲸鱼与数据](docs/my-whale.md)
- [插件目录与各插件使用说明](docs/plugins/README.md)
- [插件准入、接口与验收](docs/plugin-admission.md)
- [共享阅读标签协议](docs/reading-tag-integration.md)

## 许可

[代码许可（MIT）](LICENSE) · [素材与数据许可](PROVENANCE.md)
