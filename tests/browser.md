# 浏览器端到端测试

这些测试脚本适用于 Linux 开发机。使用插件无需安装测试依赖。每轮测试都会建立独立的临时浏览器配置，只向 `xvfb-run` 创建的虚拟屏幕发送快捷键，结束后清理临时配置。

## 准备环境

1. 准备 Node.js 22 或更新版本、Python 3、Xvfb、xauth、libX11、libXtst、libespeak-ng 和 GStreamer。GStreamer 需要 WAV、Opus、VP8 和 WebM 插件。
2. 通过 `CHROME_FOR_TESTING` 指定可加载未打包扩展的 Chrome for Testing 或 Edge 可执行文件绝对路径。未设置时，脚本会尝试项目内的 `.browser-test/chrome-linux64/chrome`。
3. 在项目根目录执行 `python3 -B tests/browser-fixture.py` 生成测试音频和视频。素材来自本机合成的英语语音与测试动画，不含用户录音。脚本为每组样片生成 16 kHz 单声道 PCM WAV、VP8/Opus WebM 和带原文、起止时间的 JSON 文件。
4. 默认测试源码目录 `extension`。验收发布包时，先把可信安装包解压到隔离目录，再将 `SHENGYI_EXTENSION_DIR` 设为直接包含 `manifest.json` 的文件夹。可以使用绝对路径或相对项目根目录的路径。脚本会核对浏览器实际加载的扩展版本。

| 样片 | 内容 | 近似时长 |
| --- | --- | --- |
| `v11-mixed` | 8 句长短交替的英语，浏览器验收默认使用 | 25 秒 |
| `v11-short` | 7 句短问答 | 10 秒 |
| `v11-long` | 2 个连续长句 | 16 秒 |
| `english` | 兼容旧版测试的天气话题 | 15 秒 |

## 运行

```bash
# 只检查扩展及首次配对界面，无需服务器
./tests/browser-run.sh

# 本机回环模式，使用一次性配对码，不连接 NAS
# 需在所用 Python 环境中安装 websockets、cryptography 和 webrtcvad-wheels
python3 -B tests/browser-mock.py

# 验收已解压、预设服务地址的私有安装包，首先只查看未配对界面
export SHENGYI_EXTENSION_DIR="$PWD/.browser-test/packaged/extension"
./tests/browser-run.sh

# 真机测试，只在服务已经部署且允许占用一路翻译时执行
./tests/browser-run.sh "$PWD/.private/pairing.txt"

# 可选，在前一轮结束后使用 Edge 复测
CHROME_FOR_TESTING=/opt/microsoft/msedge/msedge ./tests/browser-run.sh "$PWD/.private/pairing.txt"

# 恢复测试源码目录
unset SHENGYI_EXTENSION_DIR
```

回环模式走相同的 WebSocket 服务、配对加密和语音分段流程，用按片段时长生成的双语句子替代模型推理。真机模式向所选扩展预设的服务地址发送样片中的合成英文语音。公开源码默认连接本机，如需测试 NAS，请使用预填了正确地址的私有安装包。两种模式都通过 Chrome DevTools 的私有管道观察临时浏览器，执行下列检查。

- 首次配对默认为“整句优先”。从网页视频取音，验证原声直通输出，用虚拟无声设备代替物理扬声器。
- 观察字幕内容变化，区分当前中英文与可选的上一句中文，忽略隐藏行。只要整句模式显示了任何标为草稿的字幕，测试就会失败。
- 在普通窗口和原生全屏中查看字幕。长句之后出现短句时，上一句中文应继续显示。测试至少观察两句同时可见 0.7 秒，再暂停播放。
- 切换仅中文和双语，在同一会话中切换到“实时草稿”。跳到下一个长句，确认所有旧字幕消失、草稿出现并由正式字幕取代，再切回整句模式。
- 快捷键停止后检查取音文档已释放。回环模式还会在草稿显示期间切回整句，检查草稿立即消失且本句内容不丢失，并重新启动验证换页后自动释放取音。

截图和运行时文件都写入 `.browser-test`，请勿提交或打包。截图名以 `v11-` 开头，回环截图带有 `mock-`。测试只在配对前或输入框已清空后截取弹窗。给脚本传递仅本人可读的配对文件路径，避免在命令行中直接写入配对码。
