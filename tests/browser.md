# 浏览器端到端测试

以下步骤用于 Linux 开发机。日常安装插件无需这些依赖。测试会新建临时浏览器配置，只向由 `xvfb-run` 创建的虚拟屏幕发送快捷键，并在结束后清理该配置。测试不会打开用户的真实浏览器资料。

## 准备

- 安装 Node.js 22 或更新版本、Python 3、Xvfb、xauth、libX11、libXtst、libespeak-ng 和 GStreamer。GStreamer 需包含 WAV、Opus、VP8 和 WebM 插件。
- 用 `CHROME_FOR_TESTING` 指定支持加载未打包扩展的 Chrome for Testing 或 Edge 可执行文件的绝对路径。未指定时会尝试项目下的 `.browser-test/chrome-linux64/chrome`。
- 在项目根目录运行 `python3 tests/browser-fixture.py`，合成本地英文 WAV 和带视频轨的 WebM。这些测试素材不含第三方视频、歌曲或用户录音。

## 执行

```bash
# 只检查扩展加载和首次配对界面
./tests/browser-run.sh

# 本机回环模式，使用一次性测试码，无需连接 NAS
# 需在所用 Python 环境中安装 websockets、cryptography 和 webrtcvad-wheels
python3 -B tests/browser-mock.py

# 连接已部署的 NAS，使用仅本人可读的配对文件
./tests/browser-run.sh "$PWD/.private/pairing.txt"
```

回环测试使用项目的 WebSocket 服务、加密协议和语音活动检测，仅用固定的双语文本替代模型推理。它还检查仅中文与双语切换、停止后重启和导航清理。真实服务测试使用已配置的默认 NAS 地址，发送合成视频中的英文语音。两种模式都检查配对弹窗、取音、原声直通连接、普通及全屏字幕、进度跳转后的字幕清理和快捷键停止。为了不打扰使用电脑的人，声音输出指向虚拟无声设备，测试没有验证外部扬声器音量。

生成的截图和运行时数据保存在 `.browser-test`，不应放进插件发布包。测试工具只在配对前及配对输入框已清空后截取弹窗。请始终传配对文件路径，不要将配对码直接写进命令行或测试代码。
