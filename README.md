# LUMIX 洗衣机管理器 · Windows 0.20.0

面向摄影师的本地照片管理工具。支持从存储卡和本地目录选片，按活动与人物整理照片，关联 JPEG 和 RAW，并与本机 Photoshop 配合使用。

[下载 Windows 便携包](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.20.0/LUMIX-Photo-Manager-Windows-0.20.0.zip)　·　[本版附件与校验](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.20.0)　·　[Windows 版本历史](https://github.com/Edison-0315/lumix-laundry-photo-manager/blob/main/docs/Windows-版本历史.md)

这是历史版本，供回顾或对照使用。请使用单独的照片库副本试用旧版，避免用旧版直接打开新版照片库。

## 本版更新

- 从已选照片、活动人物或跨活动身份导出返图。优先使用封面，其次使用最新关联成片，可选文件夹或 ZIP。
- 可单独附带原片 JPEG，自动处理重名且不覆盖。支持按场次保存角色备注和查看出片进度。
- 将筛选保存为动态智能相册，规则会随照片变化更新，删除规则保留照片。

## 快速开始

1. 在 Windows 11 上下载 `LUMIX-Photo-Manager-Windows-0.20.0.zip`。完整解压到新目录，保留同目录下的 `_internal` 文件夹。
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

源码取自对应的历史提交。

由 Edison-0315 制作。LUMIX 字标用于个人设计展示，本项目与 Panasonic / LUMIX 无官方隶属关系。
