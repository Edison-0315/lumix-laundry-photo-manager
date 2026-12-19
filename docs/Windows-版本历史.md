# LUMIX 洗衣机管理器 · Windows 版本历史

[下载 0.24.0 稳定版](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/download/v0.24.0/LUMIX-Photo-Manager-Windows-0.24.0.zip)　·　[试用 1.0.0 RC1](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v1.0.0-rc.1)　·　[查看全部发布](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases)

按功能演进倒序整理了 37 个 Windows 版本。点击版本号可查看发布说明、下载便携包和获取源码。0.12 的原版与模块化预览分开保留。

请完整解压 Windows 包后再启动。旧版仅建议用于回顾和对照，试用前备份照片库，不要直接用旧版打开新版照片库。

## 照片库安全与返图进度

### [1.0.0 RC1](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v1.0.0-rc.1) · 备份、恢复和返图的进度与取消

- 备份、恢复、返图文件夹和 ZIP 导出现在显示实际步骤与文件进度。
- 暂存阶段可以取消，程序会等待当前文件处理结束并清理暂存内容。最终写入开始后等待真实结果。
- 这是原版 Windows 的候选版本。请先备份照片库，使用副本试用，保留可用的稳定版。

### [0.24.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.24.0) · 人物纠错记忆与大库提速

- 标为背景路人的人脸在重新识别时继续被忽略。清晰度提示明确建议放大核对眼部。
- 按批读取照片与关联文件，减少大库浏览时重复打开数据库的次数。
- 备份、恢复和返图前先核对可用空间。区分当前照片库的智能相册和可跨库复用的保存筛选。

### [0.23.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.23.0) · 启动恢复、缺失提醒与收取保护

- 上次照片库无法打开时显示具体原因，支持重试或切库。选片时标出库内缺失，便于进入维护找回。
- 单张修图仅自动收取唯一匹配文件。返图按照片组分配编号，减少同名文件混淆。
- 新恢复库重新核对回收站文件归属。旧库缺失凭证或孤立记录只报告，不擅自认领或删除。

### [0.22.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.22.0) · 照片库维护、找回和备份

- 手动执行快速或深度检查。按内容查找移走的文件，确认后复制回原位，外部文件保留。
- 提供管理数据备份、完整备份和恢复到新目录。管理数据备份还需要原有照片文件。
- 显示共享预览缓存的空间占用，确认后只清理可重新生成的内容。

## 从选片到返图

### [0.21.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.21.0) · 清晰度提示与人脸纠错

- 按需在本机分析连拍和局部清晰度，标记组内推荐和疑似模糊项，保留全部原片供人工决定。
- 集中查看待分类、多人和低置信度照片，支持批量归类、忽略背景路人和设置本场参考照。

### [0.20.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.20.0) · 返图导出、角色备注和智能相册

- 从已选照片、活动人物或跨活动身份导出返图。优先使用封面，其次使用最新关联成片，可选文件夹或 ZIP。
- 可单独附带原片 JPEG，自动处理重名且不覆盖。支持按场次保存角色备注和查看出片进度。
- 将筛选保存为动态智能相册，规则会随照片变化更新，删除规则保留照片。

### [0.19.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.19.0) · 成片对照与眼部对焦

- 在右侧通过缩略图、导出时间、分辨率、大小和备注区分成片版本。
- 支持原片与成片滑动对照、快速切换和并排比较，可从比较结果设置封面。
- 预览和多图比较可定位人眼，合照可切换人脸，方便查看焦点和表情。

### [0.18.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.18.0) · 可暂停、插队和调整顺序的修图队列

- 暂停后停止收取和自动打开，重启仍保持暂停。恢复时补查暂停期间导出的成片。
- 可跳过当前、拖动调整等待顺序、移出等待项，或把新照片加到下一张或队尾。
- 保存过的工程和 XMP 修改影响跳过后的原片状态。归属不清的工程需要确认。

### [0.17.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.17.0) · 按编号送修与跨目录选片篮

- 粘贴多个照片编号，唯一匹配项预选，重号手动确认，未找到的编号单列。
- 支持恢复上次选片、按当前库核对已导入格式，以及为不同入口分别保存排序偏好。

### [0.16.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.16.0) · 相邻照片预加载

- 选片、照片库和所有照片分别记住滚动位置。优先渲染当前屏幕附近的卡片。
- 按浏览方向预加载相邻照片，新图就绪前保留上一张画面，减少连续切图时闪黑。

## 修图队列、导入与预览修复

### [0.15.4](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.15.4) · 跨目录导入与防止成片串图

- 导入默认覆盖全部勾选，也可只导入当前可见项。失败或未处理的项目能按原活动和格式重试。
- 队列只自动收取唯一匹配当前原片的成片，避免把上一张的再次导出关联到下一张。

### [0.15.3](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.15.3) · 侧栏过渡和双击缩放

- 切换工作区时保持网格、工具栏和底栏位置，过渡期间可继续操作。
- 大图双击围绕落点放大，原始像素就绪后过渡到 100%，再双击回到适应窗口。

### [0.15.2](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.15.2) · 队列进度和大图方向键

- 批量修图开始时展开一次底栏，显示当前照片、完成数量与等待顺序。后续可手动收起。
- 恢复大图左右方向键切图，扫描首屏和切图加入短过渡，切换工作区时优先显示首批卡片。

### [0.15.1](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.15.1) · 修复右侧批量修图

- 多选后，从右侧详情开始修图会提交当前可见的已选照片，避免只处理第一张。
- 待修和已修可以混合排队。有可用工程时优先打开工程，收取成片后继续下一张。

### [0.15.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.15.0) · 自动归类、修图队列与成片版本

- 导入后仅在当前活动自动匹配人物，保留人工分类。多张照片可依次打开修图，每场活动分别记住导出目录。
- 成片按原片名和版本号保存，区分封面与最新版。取消关联的成片可找回或单独移入回收站。
- 底部显示可展开的队列进度。大图支持双击缩放，网格可用 Ctrl 加滚轮调整缩略图。

## 所有照片与专业选片

### [0.14.6](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.14.6) · 侧栏切换稳定性

- 固定侧栏滚动条占用的宽度，减少切换时选中高亮突然跳到终点的情况。
- 把玻璃材质贴图的编码和读取移出切换的同步步骤，丢弃尺寸已经过期的结果。

### [0.14.5](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.14.5) · 上一级返回与重复点击修复

- 返回按钮按目录和人物层级工作，到根目录后禁用。重复点当前活动保留选择和筛选。
- 切换入口复用已加载的照片列表，大量卡片分批显示。修正选中勾的位置并精简快捷键。

### [0.14.4](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.14.4) · 修复展开人物时的卡顿

- 已展开的人物菜单切回照片库时保持展开，手动收起也不再重建整片照片网格。
- 减轻缩略图滑杆调整列数时的跳动，统一筛选和选片工具栏的外观。

### [0.14.3](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.14.3) · 连续导航与选择反馈

- 选片、照片库和所有照片共用滑动高亮，切换时主区和侧栏同步过渡。
- 照片与文件夹的选择和取消加入勾选、边框与轻微收放反馈，连续多选时命中位置不变。

### [0.14.2](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.14.2) · 统一人物浏览入口

- 「全部人物」和「跨活动人物」并列显示。可以从侧栏直接进入，也可在主区按人物文件夹浏览。
- 两处都能重命名或移除跨活动身份。移除身份保留原活动目录和照片。

### [0.14.1](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.14.1) · 所有照片视图

- 用一个入口平铺查看当前库中不同活动的照片，包含合照和待分类，排除来源和回收站。
- 同组 JPEG、RAW 和关联成片保持在一起，可组合筛选活动、人物、时间、格式和评分。

### [0.14.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.14.0) · 五星评分、连拍选优和人物关联

- 评分与临时勾选分开保存，可按星级、日期和人物筛选。相近连拍可生成候选组，分组不移动原片。
- 支持两图或四图比较、固定参考图和同步缩放。同一位模特在不同活动中的照片可以关联到同一身份。

### [0.13.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.13.0) · Photoshop 修图引导

- 从一张照片开始修图，选择导出文件夹，按步骤查看原片归档、工程保存和成片收取状态。
- 监测导出的图片和工程。存在多个候选文件时可以人工确认，减少来回打开文件夹的操作。

## 界面交互与模块整理

### [0.12.1](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.12.1) · 文件夹缩放修复

- 文件夹封面维持 4∶3，缩略图尺寸跟随滑杆，减少跨列时的跳动。
- 优化连续拖动时的布局和设置保存，原发布页包含更新宣传片。

### [0.12 模块化版](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.12.0-modular) · 0.12 模块化整理版

- 保留 0.12 的界面和原有照片库格式，将状态、查询、弹窗和功能控制器拆分为独立模块。
- 后端将不同业务拆为服务，继续共用同一个照片库、操作日志和恢复机制。适合对照重构前后的源码。

### [0.12.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.12.0) · 窗口与文件夹转场

- 打开和关闭窗口、弹窗时加入短过渡。双击文件夹进入照片列表，返回时重新指向原来的文件夹。
- 处理滚动位置恢复和连续切换，避免过期的转场挡住鼠标操作。

### [0.11.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.11.0) · 暗色界面与连续切换

- 恢复深色侧栏，减弱厚重亮边和叠层效果，照片本身保持原有色彩。
- 修复切换「选片」「照片库」时导航指示突然复位的问题，快速反向点击可从当前位置继续移动。

### [0.10.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.10.0) · 浅色侧栏与深色照片区

- 侧栏和工具控件改用浅色半透明材质，照片工作区保持深色，便于集中看图。
- 细化导航选中反馈、人物列表展开与收起，以及缩略图尺寸滑杆的显示。

### [0.9.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.9.0) · 悬浮工具栏与预览转场

- 选片操作栏悬浮在照片上方，末行留出滚动空间。修图阶段的选中指示可以连续滑动。
- 从缩略图展开大图，切换照片或缩放时可立即打断动画。弹窗内容独立滚动。

### [0.8.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.8.0) · 在大图里完成选片

- 打开大图后，滚轮围绕鼠标指向的位置缩放，左右键翻到下一张时先显示完整构图。
- 可在预览中直接勾选或取消，回到网格后继续使用刚才的选择。补充读取失败重试和拖动边界处理。

## 最早的本地照片管理流程

### [0.7.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.7.0) · 照片库管理与目录清理

- 归档或删除照片后，清理已知的空目录。删除整库前需核对库名，确认后移入 Windows 回收站。
- 更新圆角、图标和半透明界面。发布页保留宣传片和可编辑工程。

### [0.6.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.6.0) · 更名与拍摄信息

- 应用更名为「洗衣机管理器」，使用 LUMIX 字标。
- 可选择导入活动、删除活动，在详情中核对文件大小、拍摄时间和相机参数。

### [0.5.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.5.0) · 回收站和上一级导航

- 回收站支持选择多项永久删除或清空。
- 侧栏单击进入，人物文件夹展示样片，新增返回入口。

### [0.4.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.4.0) · 活动创建与人物文件夹

- 遇到不可读的 SD 卡文件时，保留能读取的项目并报告错误。
- 导入时可创建活动，人物区支持折叠、管理和按文件夹浏览。

### [0.3.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.3.0) · 分开读取 JPEG 与 RAW

- 可分别读取 JPEG 和 RAW，也能处理放在不同目录下的文件。
- 增加新建照片库、右键操作与移除照片的入口。

### [0.2.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.2.0) · 缩略图和批量选片

- 改进读取取消、缩略图加载和鼠标拖动多选。
- 支持按子目录浏览，补上成片标记、取消关联与导入目标选择。

### [0.1.0](https://github.com/Edison-0315/lumix-laundry-photo-manager/releases/tag/v0.1.0) · 第一版 Windows 选片工具

- 以「片集」为名发布。支持从存储卡挑照片并导入本地照片库。
- 按活动和人物整理原片，关联 Photoshop 进行修图。

## 归档说明

- 0.1 至 0.5 使用早期名称「片集」。0.6 开始使用「洗衣机管理器」和 LUMIX 字标。
- 0.8 至 0.12 的源码包中有沿用的早期版本常量，发布编号按原始交付包和项目配置核对。
- 0.15.1 和 0.15.2 没有独立提交。归档源码采用原包界面资源与核对过的后端，构建脚本和测试以 0.15.3 为基础。
- 部分早期便携包已移除内部计划和验证记录。程序与运行文件逐一核对，下载校验以各发布页的附件为准。
