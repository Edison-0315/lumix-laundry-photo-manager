# LUMIX 洗衣机管理器 · Windows 0.12 模块化版

面向摄影师的本地照片管理工具。支持从存储卡和本地目录选片，按活动与人物整理照片，关联 JPEG 和 RAW，并与本机 Photoshop 配合使用。

[下载 Windows 便携包](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.12.0-modular/LUMIX-Photo-Manager-Windows-0.12-modular.zip)　·　[本版附件与校验](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.12.0-modular)　·　[Windows 版本历史](https://github.com/Edison-0315/lumix-laundry-photo-manager/blob/main/docs/Windows-版本历史.md)

这是 0.12 同期的模块化预览，保留独立下载。另见 [0.12 原版](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.12.0)。

## 本版更新

- 保留 0.12 的界面和原有照片库格式，将状态、查询、弹窗和功能控制器拆分为独立模块。
- 后端将不同业务拆为服务，继续共用同一个照片库、操作日志和恢复机制。适合对照重构前后的源码。

## 快速开始

1. 在 Windows 11 上下载 `LUMIX-Photo-Manager-Windows-0.12-modular.zip`。完整解压到新目录，保留同目录下的 `_internal` 文件夹。
2. 退出旧版，双击 `洗衣机管理器.exe`。界面依赖 Microsoft Edge WebView2 Runtime。
3. 打开或新建本地照片库。先选择来源浏览照片，勾选后导入。导入会复制文件，存储卡上的原件保持原样。

更多操作见 [使用说明](docs/使用说明.md)。

## 从源码运行

使用 Python 3.12 x64。先创建虚拟环境，再运行以下 PowerShell 命令。

```powershell
python -m pip install -r requirements-dev.txt
python packaging/fetch_models.py
python run.py
```

模型文件来自上游项目，下载时会核对校验值。Windows 打包脚本位于 `packaging/build.ps1`。第三方软件和模型许可见 [第三方声明](THIRD-PARTY-NOTICES.md) 与 [许可证目录](licenses/)。

源码来自当时的独立源码包。早期版本的 Python 内部版本常量沿用了 0.7.0，发布编号以原始交付包和项目配置为准。

由 Edison-0315 制作。LUMIX 字标用于个人设计展示，本项目与 Panasonic / LUMIX 无官方隶属关系。
