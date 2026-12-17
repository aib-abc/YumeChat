# YumeChat

**aib-abc 制作的 Windows 桌面工作台**　·　[下载 Windows x64 免安装版](https://github.com/aib-abc/YumeChat/releases/download/v2.0.0/YumeChat-2.0.0-x64.zip)　·　[版本与校验文件](https://github.com/aib-abc/YumeChat/releases/tag/v2.0.0)　·　[DeepSeek Harness 插件](https://github.com/aib-abc/YumeChat-Harness)

从一段对话开始，写成逐镜脚本，或走进一条可以自由漫游的街道。切换到课堂，还能看讲解、拖动参数、做题。对话、分镜、教学、角色、模型、Agent、HTML 与设置都在同一个窗口里。

![温室植物园主题与 Hiyori 舞台](docs/screenshots/chat-greenhouse.png)

> 公开版本包含 11、ATRI 和 Hiyori 三个模型、七份课程资源与三维场景。**不附带专有 Cubism Core 或任何人的 API Key。** 截图来自使用示例对话和本机 Core 的隔离测试。文本聊天、课堂资料、分镜排版和漫步均不依赖 Core。

## 第一次使用

1. 下载上方的 Windows x64 ZIP，校验后解压到有写入权限的新目录，保留 `resources` 等文件。启动 `YumeChat.exe`。本版本未做 Windows 代码签名。
2. 无需联网即可在「分镜」打开示例，在「教学」选择课程，或在「HTML」漫游。首次进入对话时可在「模型」检查 Live2D 运行库。
3. 在「设置」中填写本人的接口与密钥。DeepSeek 默认地址为 `https://api.deepseek.com/v1`，模型标识为 `deepseek-flash`，参考 [DeepSeek 更新日志](https://api-docs.deepseek.com/zh-cn/updates/)。兼容接口请核对服务地址再填写密钥。对话、AI 出题和 AI 分镜可能产生服务费用。
4. 「设置 → 外观主题」可以即时切换风格、调整面板间距与动效。输入中的草稿保留。可按需自定义聊天和舞台背景。
5. 希望从 Harness 调用时，另见[插件安装说明](https://github.com/aib-abc/YumeChat-Harness#双击安装)。只有 Agent、外部语音服务、Manim 制作等扩展能力才需要另配对应的运行环境。发布包没有预装个人 Skills。

在 PowerShell 运行 `Get-FileHash .\YumeChat-2.0.0-x64.zip -Algorithm SHA256`，将结果与 Releases 上的 `SHA256SUMS.txt` 对照。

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

## Live2D 安装与许可

打开「模型」查看两代运行库状态，阅读协议并选择「安装运行库」。应用会检查本机已配置的可信文件。首次安装后在角色页绑定模型。未手动绑定时，应用会在可运行的内置模型中优先使用 Hiyori。

| 模型 | 格式 | 运行文件 |
| --- | --- | --- |
| 11 | Cubism 2.1，.model.json | 单独提供获授权的 `live2d.min.js` |
| ATRI、Hiyori | Cubism 3 及更新格式，.model3.json | 选择 [Cubism SDK for Web](https://www.live2d.com/en/sdk/download/web/) 的 ZIP 或 `live2dcubismcore.min.js` |

新版 SDK 不能代替旧版 2.1 文件。安装仅从用户选定的本机文件读取。确认新版本前，请核实来源和摘要。也可用 `YUMECHAT_LIVE2D_CORE_DIR` 指定包含已知可信版本的绝对目录。11 原始清单中一项动作缺少配套文件，加载器会跳过该项，保留其他动作。

「设置 → Live2D」中可开关文字气泡，选择上、下、左、右位置，调整角色大小、位置和嘴型同步。若出现空白，请检查对应版本、模型绑定、显卡驱动和 WebGL 支持。

![两代 Core 检测和安装入口](docs/screenshots/models.png)

使用前请查看 [Live2D 专有软件许可](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html) 和 [SDK 发布许可说明](https://www.live2d.com/en/sdk/license/)。二次发布、模型导入型应用或商业用途，请先向相关权利人核实适用条款。不要把本机安装的 Core 放入公开仓库或公开压缩包。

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
npm run check:gallery
node scripts/export-source.mjs --check
npm run pack:win -- --targets zip --out release/windows
```

若已取得两代 Core 的使用权，可在本地 `runtime/core/` 放入对应的两份文件，执行 `npm run selftest:live2d` 完成像素、动作与缺库恢复测试。普通构建始终排除 Core。本地开发测试可使用 `npm run pack:win -- --local-core --targets dir --out release/private-test`，此目录只能自用。打包前会核验 `public-assets.json` 中的运行资源散列。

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
