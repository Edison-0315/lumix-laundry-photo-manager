# LUMIX 洗衣机管理器 · Windows 1.0.0 RC1

面向摄影师的本地照片管理工具。支持从存储卡和本地目录选片，按活动与人物整理照片，关联 JPEG 和 RAW，并与本机 Photoshop 配合使用。

[下载 Windows 便携包](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v1.0.0-rc.1/LUMIX-Photo-Manager-Windows-1.0.0-rc.1.zip)　·　[本版附件与校验](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v1.0.0-rc.1)　·　[Windows 版本历史](https://github.com/Edison-0315/lumix-laundry-photo-manager/blob/main/docs/Windows-版本历史.md)

这是 Windows 候选版。建议先用照片库副本试用。日常使用可选择 [0.24.0 稳定版](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.24.0)。

## 本版更新

- 备份、恢复、返图文件夹和 ZIP 导出现在显示实际步骤与文件进度。
- 暂存阶段可以取消，程序会等待当前文件处理结束并清理暂存内容。最终写入开始后等待真实结果。
- 这是原版 Windows 的候选版本。请先备份照片库，使用副本试用，保留可用的稳定版。

## 快速开始

1. 在 Windows 11 上下载 `LUMIX-Photo-Manager-Windows-1.0.0-rc.1.zip`。完整解压到新目录，保留同目录下的 `_internal` 文件夹。
2. 退出旧版，双击 `洗衣机管理器.exe`。界面依赖 Microsoft Edge WebView2 Runtime。
3. 打开或新建本地照片库。先选择来源浏览照片，勾选后导入。导入会复制文件，存储卡上的原件保持原样。

更多操作见 [使用说明](docs/使用说明.md)。

## 从拍摄到返图

| 环节 | 可以做什么 |
| --- | --- |
| 选片 | 从 SD 卡或本地文件夹浏览 JPEG 和 RAW，把不同目录勾选的照片放在同一个选片篮里。 |
| 归类 | 按活动和人物归档，按星级和日期筛选。单独查看跨活动人物，手动纠正人脸归类。 |
| 审片 | 比较连拍，放大眼睛检查焦点，对照原片与多版成片。 |
| 修图 | 粘贴照片编号开始 Photoshop 队列。可暂停、跳过、插队，按活动记住导出目录。 |
| 返图 | 优先复制当前封面或最新关联成片，选择文件夹或 ZIP，可附带原片 JPEG。 |
| 维护 | 手动检查缺失文件，按内容找回。备份管理数据或完整库，恢复到新目录。 |

## 历史宣传片

[![0.12.1 更新宣传片](docs/media/update-0.12.1-preview.gif)](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.12.1/LUMIX-Update-0.12.1-1080p60.mp4)

[观看或下载完整宣传片（90.35 秒，1080p60，无音乐、无旁白）](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.12.1/LUMIX-Update-0.12.1-1080p60.mp4)。展示真实 Windows 应用的导航、预览、窗口与文件夹动效、缩略图修复和模块架构。保留旋转融合片头并加入“更新”，片尾附 Edison-0315 与 GitHub。

[查看 0.7 宣传片与工程](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.7.0)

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
