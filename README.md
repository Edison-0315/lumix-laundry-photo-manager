# LUMIX 洗衣机管理器 · v0.16.0

**[下载 Windows 便携包](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.16.0/LUMIX-Photo-Manager-Windows-0.16.0.zip)** · [版本说明与校验文件](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.16.0)

## Windows 11 · 0.16.0

从 SD 卡选片到 Photoshop 导出，照片按活动和人物整理。

本次更新为**流畅度与大图预加载专项优化**，延续现有深色液态玻璃设计与连续动效，保留全部框选、缩放、文件夹转场和修图队列功能。

- **三入口切换流畅化**　对查询结果记忆化并复用侧栏目录节点，首屏外卡片延迟渲染（`content-visibility: auto`），在顶部「选片／照片库／所有照片」玻璃高亮滑动期间保护帧率；同一会话内切回自动记住各自滚动位置。
- **双层有界预览缓存**　缩略图与大图采用有界内存缓存，大幅减少重复跨进程读取，快速滚动时跳过已滑出视口的请求；点击详情或重新打开大图仍核对磁盘文件变化，外部 Photoshop 保存后立即刷新。
- **大图预加载与零闪黑切图**　按 `←` / `→` 方向提前预解码相邻大图，连续切图无缝替换不闪黑；跳过预读范围慢读时保留旧图、超过约 100ms 轻压暗提示加载并暂锁选中/评分/缩放防误触。

### 使用方法

下载 `LUMIX-Photo-Manager-Windows-0.16.0.zip` 并完整解压。关闭旧版后运行「洗衣机管理器.exe」，可直接打开现有照片库。需要 Microsoft Edge WebView2 Runtime。

[更新日志](https://github.com/Edison-0315/lumix-laundry-photo-manager/blob/v0.16.0/docs/0.16.0-更新日志.md) · [使用说明](https://github.com/Edison-0315/lumix-laundry-photo-manager/blob/v0.16.0/docs/使用说明.md) · [历史版本](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases)

## 主要功能

- **挑片**　支持五星评分、连拍候选组、两图或四图比较、同步缩放和组合筛选。
- **人物与照片库**　导入后在本机识别当前活动人物，支持跨活动人物和「所有照片」。
- **修图**　从右侧多选按队列逐张修图，记住各活动导出目录，优先打开已收取的工程。底栏可查看队列进度。
- **成片**　新导出按原片名和版本号保存，支持更换封面、查看历史、重新关联和单独回收。
- **预览与导航**　大图左右键切图，双击在适应窗口和原始 100% 之间切换。优化侧栏高亮及主区过渡。

## 0.12.1 历史宣传片

[![0.12.1 更新宣传片](docs/media/update-0.12.1-preview.gif)](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.12.1/LUMIX-Update-0.12.1-1080p60.mp4)

[观看或下载完整宣传片（90.35 秒，1080p60，无音乐、无旁白）](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.12.1/LUMIX-Update-0.12.1-1080p60.mp4)。展示真实 Windows 应用的导航、预览、窗口与文件夹动效、缩略图修复和模块架构。保留旋转融合片头并加入“更新”，片尾附 Edison-0315 与 GitHub。

## 版本下载

0.1–0.5 使用原名称“片集”，0.6 起更名“洗衣机管理器”。每个发布页保留对应 Windows 程序包、源码包和 SHA-256 校验值。

| 版本 | 主要更新 | 发布页 |
|---|---|---|
| **0.16.0** | 三入口切换流畅化、双层预览缓存、大图方向预加载与零闪黑切图 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.16.0) |
| 0.15.4 | 跨目录导入、未完成项重试、队列成片归属保护 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.15.4) |
| 0.15.3 | 选片比较、跨活动人物、修图队列与成片版本管理 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.15.3) |
| **0.12.1 正式版** | 缩略图比例与连续调整修复；累计玻璃动效升级；前后端模块化。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.12.1) |
| 0.1 | 首个 Windows 便携版：选片、导入、本机人脸分组、Photoshop 关联和原片归档。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.1.0) |
| 0.2 | 优化选片取消、批量选择和缩略图；补全文件夹浏览、成片标记及导入流程。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.2.0) |
| 0.3 | 支持 JPEG/RAW 分目录读取，增加照片库管理和照片删除入口。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.3.0) |
| 0.4 | 隔离不可读 SD 条目，补全活动创建、人物管理与人物文件夹浏览。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.4.0) |
| 0.5 | 完善回收站永久删除、多选、侧栏导航、人物文件夹示例与返回功能。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.5.0) |
| 0.6 | 更新洗衣机管理器品牌、活动删除、导入活动选择、照片参数与格式徽标。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.6.0) |
| 0.7 | 清理托管空目录，支持照片库回收删除，更新圆角与磨砂界面。 | [下载](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.7.0) |

## 源码开发

Python 3.12 x64；安装 requirements-dev.txt 后运行 python run.py。重新打包前用 python packaging/fetch_models.py 下载并校验模型。运行测试使用 python -m pytest，Windows 打包脚本为 packaging/build.ps1。

第三方依赖与模型许可见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 和 licenses/。旧宣传片素材来源见 docs/media/materials.md；更新宣传片素材与许可见发布附件的可编辑工程。

由 Edison-0315 制作。LUMIX 字标用于本项目的个人设计展示，本项目与 Panasonic / LUMIX 无官方隶属关系。
