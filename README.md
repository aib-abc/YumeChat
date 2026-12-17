# YumeChat

**aib-abc 制作的 Windows 桌面工作台**　·　[下载 Windows x64 免安装版](https://github.com/aib-abc/YumeChat/releases/download/v2.0.1/YumeChat-2.0.1-x64.zip)　·　[版本与校验文件](https://github.com/aib-abc/YumeChat/releases/tag/v2.0.1)　·　[DeepSeek Harness 插件](https://github.com/aib-abc/YumeChat-Harness)

从一段对话开始，写成逐镜脚本，或走进一条可以自由漫游的街道。切换到课堂，还能看讲解、拖动参数、做题。对话、分镜、教学、角色、模型、Agent、HTML 与设置都在同一个窗口里。

![温室植物园主题与 Hiyori 舞台](docs/screenshots/chat-greenhouse.png)

> **2.0.1 完整解压就能显示角色。** 11、ATRI、Hiyori 和两代兼容引擎都在压缩包里。离线即可切换模型、播放动作和导入新模型，无需下载 SDK、登录或填写 API Key。另含七份课程资源和三维场景。

## 第一次使用

1. 下载上方的 Windows x64 ZIP，校验后解压到有写入权限的新目录，保留 `resources` 等文件。启动 `YumeChat.exe`。本版本未做 Windows 代码签名。
2. 无需联网即可在「分镜」打开示例，在「教学」选择课程，或在「HTML」漫游。首次进入对话默认显示 Hiyori，切换到「模型」即可导入自己的模型。
3. 在「设置」中填写本人的接口与密钥。DeepSeek 默认地址为 `https://api.deepseek.com/v1`，模型标识为 `deepseek-flash`，参考 [DeepSeek 更新日志](https://api-docs.deepseek.com/zh-cn/updates/)。兼容接口请核对服务地址再填写密钥。对话、AI 出题和 AI 分镜可能产生服务费用。
4. 「设置 → 外观主题」可以即时切换风格、调整面板间距与动效。输入中的草稿保留。可按需自定义聊天和舞台背景。
5. 希望从 Harness 调用时，另见[插件安装说明](https://github.com/aib-abc/YumeChat-Harness#双击安装)。只有 Agent、外部语音服务、Manim 制作等扩展能力才需要另配对应的运行环境。发布包没有预装个人 Skills。

在 PowerShell 运行 `Get-FileHash .\YumeChat-2.0.1-x64.zip -Algorithm SHA256`，将结果与 Releases 上的 `SHA256SUMS.txt` 对照。

## 五种新主题

主题使用 CSS、SVG、Canvas 绘制，切换时仅挂载当前场景的装饰。保留原有五种配色。设置中可关闭动态装饰。

| 波光与深海 | 悠哉露营 |
| --- | --- |
| ![水族馆](docs/screenshots/chat-aqua.png) | ![松林与篝火](docs/screenshots/chat-yuru.png) |
| 书信与思念 | 电子脑全息 |
| ![皮革书架与信笺](docs/screenshots/chat-letter.png) | ![全息舞台](docs/screenshots/chat-cyber.png) |

## 分镜工作台

新建项目后粘贴剧本，或打开内置示例「潮汐来信」。生成后切换**镜头卡、时间线、表格**。打开「排版」调整列数、字号、间距和可见字段。可按镜头检查起止时间、景别、运镜、画面、台词、声音与衔接，再按意见修改。项目自动保存，支持历史版本、搜索和导出 Markdown 或适合 A4 打印的 HTML。

![温室主题的分镜板](docs/screenshots/story-greenhouse.png)
<details><summary>查看电子脑主题的分镜板</summary>

![电子脑主题分镜板](docs/screenshots/story-cyber.png)
</details>

## 看图拆题

「存在型不等式」与「双滑块与木板」各有分步演示、参数实验和随堂练习。切换「自己操作」观察图形与读数变化。可直接做离线题，配置 AI 后也能按要求生成新题，检查答案并回看演示。AI 生成结果需要自行核对。

左侧目录提供三段视频、两份图解、一个互动 HTML 和全课 ZIP。点击「保存离线课程包」带走课程。课堂演示采用应用内预设的绘图逻辑，AI 只返回受校验的题目与参数。

| 书信课堂 | 水族馆课堂 |
| --- | --- |
| ![书信主题](docs/screenshots/lesson-letter.png) | ![蓝色课堂](docs/screenshots/lesson-aqua.png) |

## 坂道来信

新建的 HTML 收藏库默认打开「坂道来信」。按 **G** 或点「漫游」进入自由视角，WASD 移动，Q / E 下降或上升，Shift 加速，拖动鼠标环视，滚轮变焦，Esc 返回。可选流畅、自适应和高画质。隐藏或暂停场景时停止绘制。也可收藏自己的可信 HTML。

![坂道来信实机画面](docs/screenshots/scene-guest.png)

<a id="live2d-安装与许可"></a>
## Live2D 模型与许可

默认角色会使用 Hiyori。打开「模型」点击模型卡片，即可为当前角色换装。切换角色后，之前的绑定会保留。

**导入自己的模型**　将包含贴图和动作的完整目录、ZIP，或目录中的 `.model.json` / `.model3.json` 拖进模型页。也可以用文件或文件夹选择器导入。点击新卡片，回到「对话」查看角色并展开动作抽屉。只有 `.moc` 或 `.moc3` 文件时，还需要对应的模型清单和贴图。

![模型库与导入入口](docs/screenshots/models.png)

| 随包模型 | 模型入口与格式 | 默认离线引擎 |
| --- | --- | --- |
| 11 | `.model.json` 与 `.moc` | YumeChat MOC，TypeScript 读取与 WebGL 绘制 |
| ATRI、Hiyori | `.model3.json` 与 `.moc3` | [Purism Core 1.1.0](https://github.com/SakuraMotion/PurismCore/releases/tag/v1.1.0)，Web v5，© 2026 Sakura Motion Project，[MIT 许可原文](runtime/purism/LICENSE) |

- 旧版读取器支持 MOC 二进制修订号 9–11。11 的清单有一项动作缺文件，程序只跳过这一项。已测试表中三个模型的显示和动作，其他导出器版本、特殊效果或扩展功能可能有差异。
- 新用户点击角色默认只播放动作，可在「设置 → Live2D」开启 AI 接话。这里也可以开关文字气泡、设定气泡方向、调整角色位置、缩放和嘴型同步。如果没有看到角色，先检查舞台开关、角色绑定、模型文件是否齐全，再检查显卡驱动和 WebGL。
- 从 2.0.0 升级时，先备份旧数据，将新版本解压到单独目录。旧版曾自行配置的受信任运行库可继续使用。公开包不含专有 Cubism Core。若使用自有授权版本，请查阅 [Live2D 专有软件许可](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html)与[发布许可说明](https://www.live2d.com/en/sdk/license/)。导入模型前请确认来源和使用权限。

## 开发与验证

面向 Windows 10 / 11 x64。开发建议使用 Node.js 22 或 24、npm 和支持 WebGL 的图形驱动。Electron、React、TypeScript 和 Vite 版本由锁文件固定。首次安装需能访问 npm 与 Electron 下载服务。

```powershell
npm ci --no-audit --no-fund
npm run dev
```

编译、自检和打包可在项目目录执行。

```powershell
npm run typecheck
npm run selftest
npm run build
npm run check:desktop
npm run check:studio -- --themes --pages
node scripts/selftest/lesson-check.cjs --media
npm run selftest:desktop
npm run selftest:live2d
npm run check:offline
npm run check:gallery
node scripts/export-source.mjs --check
npm run pack:win -- --targets zip --out release/windows
```

`selftest:live2d` 测试两代引擎、真实像素、动作和文字气泡。`check:offline` 从临时用户目录启动，禁用外部网络请求和自备引擎，检查默认模型、三种导入方式、角色绑定及动作播放。发布构建会根据 `public-assets.json` 核验资源，排除个人设置、Skills 与专有库。

## 隐私与反馈

- 本地设置、会话、模型、服务令牌和缓存可能保存在程序旁的 `YumeChatData` 或自行指定的数据目录。启动旧版同目录时兼容旧数据。请备份并妥善保护，切勿把整个工作目录或用过的便携目录公开。
- 在线服务会接收完成任务所需的内容。使用第三方接口、网页或插件前请确认其可信。不要把密钥、完整日志和未遮挡的个人目录提交到 Issues。
- [报告问题或提出建议](https://github.com/aib-abc/YumeChat/issues)时，可附上系统版本、复现步骤和已去除隐私的截图。

**YumeChat QQ 交流群　1138122366**

<img src="docs/community.jpg" width="280" alt="YumeChat QQ 交流群 1138122366 二维码">

## 许可、归属与免责声明

作者 **aib-abc**。有权授权的原创代码按 [MIT](LICENSE) 发布。倡议非营利学习和交流，该倡议不改变 MIT 的许可范围。

图标、交流群图片、Live2D 模型及其贴图、声音、动作、截图所示角色、课程、三维场景和内嵌第三方代码分别归原权利人所有。随包提供不代表授予再次传播、商用、训练或改编的权利。Hiyori 相关权利归 Live2D Inc. 等权利人。ATRI、11 及场景、课程等素材请另行取得所需授权。Electron、Chromium、React、PixiJS、pixi-live2d-display、Three.js、DeepSeek Harness 等依赖或外部工具遵循各自许可。项目为独立社区作品，与相关厂商无隶属或背书关系。

软件按现状提供，不承诺生成内容正确、服务持续可用或所有设备达到相同帧率。请核对模型输出并备份重要资料。若您认为项目中的内容侵犯了您的权益，请通过[仓库 Issues](https://github.com/aib-abc/YumeChat/issues)说明文件位置、权利来源与处理诉求。请勿公开敏感证明材料，维护者会核实并及时处理。
