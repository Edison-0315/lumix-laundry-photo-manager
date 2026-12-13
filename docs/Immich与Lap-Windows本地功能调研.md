# Immich 与 Lap：Windows 本地功能调研

调研日期：2026-11-10。

用户后续确认：仅 Windows；连拍自动建议且可调整；以五星评分为主；两图参考比较与四图比较均需；跨活动统一人物；明确不提供成片交付阶段。最低配置为七代 i5、16GB、RX560，约 800 张、内部硬盘。下文交付等内容仅为历史候选，不代表进入实施范围。后续完整方案见 `docs/superpowers/specs/2026-11-10-windows-culling-and-people-design.md`。

范围：只研究 Windows 版洗衣机管理器后续改进；macOS 已有版本不纳入本轮。未构建、安装或运行这两个项目，未修改洗衣机管理器业务代码。结论依据仓库文档、相关实现与测试源码，不能当作实际运行速度、识别准确率或设备兼容性实测。

## 研究基线

- Immich main：`5874fdf7353100322972b06fea2906d16629be20`。
- Lap main：`5da205fdf2c04f52ca1982a4390ad3662be3ac65`。
- 本应用：v0.13.0，Python、JavaScript、WebView2，已有本机 YuNet/SFace、RAW/JPEG/XMP 关联、成片和工程版本、修图任务。

REA 技能对完整开源仓库明确建议优先源码分析。本次采用 GitHub 连接器读取固定提交下的文档和源码，没有进行二进制反编译或将静态分析描述为运行观察。

## 总体判断

Lap 更贴近桌面摄影流程：比较、持久选片、规则相册、文件夹管理、RAW 显示与离线介质。Immich 更值得借鉴的是人物与照片的多对多关系、智能检索、照片堆叠及相似照片复核。

保留本应用的活动、人物、阶段目录和 Photoshop 工作方式。借鉴功能与数据关系，不引入 Immich 的完整自托管服务端，也不把 Lap 的文件夹管理方式直接替换当前托管库。

## 值得优先借鉴的功能

### 1. 两图/四图比较与同步缩放（Lap）

实现证据：`ImageViewer.vue` 有 left、right、bottomLeft、bottomRight 四个面板；`syncViewportFrom`、`handleViewportChange` 将当前视口同步到其他面板，拖拽与滚轮同步不添加动画等待。

适用：漫展同一姿势的几张连拍放在一起，对比表情、眼睛和对焦。我们可提供两图与四图模式、固定参考图、独立/同步缩放，并在比较中标记入选。保留主区单击选中、双击预览的既有规则，用明确的“比较所选”入口开启比较。

成本：中。已有大图缩放可复用，但需要多图状态、缓存和坐标映射。同步的是视口，不等于自动识别人眼并对齐。

### 2. 持久选片标记，区别于临时点选（Lap）

实现证据：`t_sqlite.rs` 中 `culling_flag` 为 0 未审阅、1 入选、2 淘汰；`FavoriteRatingControl.vue` 可修改对应状态与星级。

当前本应用的选择主要是 JS 会话中的 Set，用于执行当前操作。建议将“鼠标选中了哪些”与“照片经过挑选的结论”分开：增加未评、入选、淘汰，星级可作为后续可选项。关窗口、切活动或重插卡后保留已确认的选片结论。

成本：中。库内标记可以随库保存；SD 标记必须写在本机而非 SD，并用来源和文件身份验证恢复，不能只依赖盘符与文件名。淘汰标记不自动删除照片。

### 3. 人物纠错与合照中的人物检索（Immich）

证据：人脸文档描述人脸框、人物封面、合并、隐藏和收藏人物；`person.service.ts` 存在按人脸重新归属的接口。

我们当前每张照片只有一个目录归属 `person_id`，明确多人归合照。建议继续保留这个归档规则，另加“照片中包含哪些人”的索引。合照仍只存一份，人物 A、B 的浏览结果都能找到它；手动纠正某张脸不必移动整张合照。

跨活动复用同一模特身份也是可研究的扩展，但漫展妆容、假发、遮挡会影响效果，不能承诺换装后稳定识别。与现有按活动建人物目录的关系需要单独设计。

成本：高。涉及人物身份、脸实例与物理目录归属的分离，不能只改侧栏。现有模型与 Immich 模型不同，其阈值不能照抄。

### 4. 智能相册与不移动文件的集合（Lap）

证据：`SmartAlbumEdit.vue` 提供评分、人物、日期、相机、镜头、文件类型等规则；`t_sqlite.rs` 定义规则结构和 SQL 条件构造。Lap README 将 Collections 描述为不移动或复制原文件的组织方式。

我们可以把常用筛选保存下来，例如“已入选、尚未完成成片”“某个人物的全部成片”“本次活动待分类”。这些是结合本应用阶段信息的适配建议，不是 Lap 原有的修图阶段功能。

另外建立手动集合，例如“作品集候选”“准备发给模特”，一张照片可加入多个集合，原有文件位置保持稳定。

成本：中。先补齐持久状态与查询能力，不需要 AI。

### 5. 完全重复与视觉相似分开复核（Lap、Immich）

证据：Lap `t_dedup.rs` 对文件做 BLAKE3 哈希并按哈希和大小分组；Immich 的 duplicates utility 文档描述视觉相似候选，以及明确保留/移入回收站的复核方式。其实现会在特定情况下合并保留项的相册、标签等信息。

适用：避免反复导入同一批文件；把重复导出、近似画面集中对比。我们的导入已经有内容校验关联，新增价值主要是跨范围检查与可理解的复核界面。

必须区分完全相同文件、同一次拍摄的不同格式、近似连拍、多个修图版本。RAW、JPEG、工程、成片之间的正常关联不应被清理成重复文件。相似度与文件大小不能决定自动删哪张。

成本：完全重复中；视觉相似中至高，需要特征索引。先展示候选，由用户决定保留，再沿用现有应用回收站。

### 6. RAW 预览来源可切换（Lap）

证据：`t_raw_display.rs` 区分 embedded/rendered、是否优先配对图、自动亮度；不同策略有独立缓存标记。

当前本应用已经优先使用 JPEG、RAW 内嵌预览并在必要时解码，不应作为全新能力重复建设。值得补的是把策略交给用户：优先相机 JPEG、优先 RAW 内嵌预览、按需 RAW 解码，并显示当前正在看哪一种。

适用：S5M2 的 JPEG 与 RAW 并存，快速选片时优先相机预览。解码后的 RAW 与相机 JPEG 风格可能不同，自动提亮也应明确标识，不修改原始文件。

成本：中。真实 RW2 的色彩、方向、预览尺寸需要实拍样本验证。

### 7. 可见区域优先加载与虚拟网格（Lap，Immich 亦有类似方向）

证据：Lap `VirtualScroll.vue` 根据视口和缓冲范围生成可见项；`thumbnailScheduler.js` 对请求去重、排序、批处理，并丢弃不再需要的排队工作。

当前本应用已经延迟请求缩略图、限制并发，但 `gallery.js` 仍为全部照片创建卡片。可借鉴的是进一步减少不可见节点、滚动时重排队列优先级、取消过期排队任务，减少大活动与长人物列表的卡顿。

成本：中至高，需保留跨视口多选、框选、Ctrl+A、双击来源转场和滚动恢复；不能只换一个虚拟列表组件。

### 8. 离线硬盘照片仍可浏览（Lap）

证据：`offlineCatalog.test.mjs` 覆盖断开介质不删除目录记录、缓存预览降级、重连恢复，以及禁用依赖原文件的操作。

适用：照片存在移动硬盘，拔盘后仍能看已有缩略图、人物、选片结论与成片记录；打开 Photoshop、导出或移动原文件时提示接盘。

成本：中至高。当前库元数据在库内 `.片集`，若整个磁盘离线，必须另有本机只读索引和缓存，不能误认为现有缩略图缓存已经实现整库离线浏览。离线标记不能等同于照片被删除。

### 9. 照片堆叠（Immich）

`stack.service.ts` 提供创建堆叠、指定主图、移出成员及解散的独立操作。可把同一姿势的一组候选折叠成一张封面，展开后进行比较。它与本应用的 RAW/JPEG/工程/成片关联是两种关系，应分别保留。

这里核实的是堆叠能力，并未核实按拍摄间隔自动分连拍组。自动建议连拍组是我们可另行设计的功能，需确认连拍习惯，提供手动调整且不因堆叠自动删除照片。成本：手动堆叠中，自动建议另行评估。

## 第二批可考虑

### 本地中文语义搜索和以图找图（两者）

Immich 文档与 CLIP 编码器、Lap `t_ai.rs` 都有本地视觉/文本特征检索依据；Lap 还定义了可选多语言模型下载流程。可尝试“红色衣服”“拿伞的人”等检索，也可用一张照片找类似画面。

中文需选适当多语言模型；具体角色、服装细节和复杂动作的准确率待真实漫展样片验证。模型需要预置或一次性下载；索引生成耗时、体积、CPU/GPU与内存成本待设备信息确定。不应让选片必须等待全库 AI 建索引，也不要求云 API 或上传照片。

### 清晰度辅助（Lap）

`SharpnessGrid.vue` 与 `sharpnessGrid.ts` 对降采样图像做平滑、Sobel 梯度能量和分块显示。可辅助放大检查；它不能直接判定眼睛是否合焦、是否眨眼或照片是否值得保留。高 ISO、背景纹理和浅景深都会影响判断，不建议据此自动淘汰。

Lap 另有 MakerNote 对焦区域读取，但本次所读实现不能证明支持用户 S5M2 的完整对焦点信息，暂不列入承诺功能。

### 选片拼图/联系表（Lap）

`Montage.vue` 支持多种拼图布局及另存图片。适配建议是将人物候选图生成带文件编号的联系表，方便微信沟通。文件编号、修图/待交付状态与交付清单是本应用可增加的设计，不是已核实的 Lap 原功能。

### 批量改名预览（Lap）

`t_batch_rename.rs` 先生成预览与冲突检查，执行时复核预览身份，并让配对文件跟随主文件。适用于成片交付统一命名。建议先做“导出副本命名”，再考虑修改托管原片名称，避免影响 Photoshop 工程的外部引用。

### 元数据备份与 XMP 互通（两者）

Lap 有数据库备份界面；Immich 文档描述评分、标签、描述等 XMP 读写，保留未知字段。Lap README 对元数据留在本地数据库的描述与其新加入的显式 XMP 保存测试有范围差异，不宜笼统断言所有字段都自动互通。

我们可先备份本应用的目录、元数据和关联记录；数据库备份不等于原片备份。XMP 写回应只作用于用户授权的托管文件，保留 Adobe 的调整字段，避免与 Photoshop 同时写入；SD 来源继续只读。

## 本轮不推荐优先引入

- Immich 的多用户、OAuth、手机自动上传、公开分享服务与整套容器部署：不符合当前单机摄影工作台的主要需求。
- 地图：当前漫展流程收益低，且地图瓦片并非天然离线；完全离线地图还需要额外数据。
- 完整内置修图器：用户主流程已使用 Photoshop，先完善版本与交付更直接。
- 回忆、360 度、Live Photo、视频转码：两项目有对应能力，但当前照片工作流尚未显示其优先需求。
- 直接引入 Lap 的默认匿名统计与联网更新行为：其“本地处理”不等于完全不联网。我们的功能方案应分别说明离线核心、可选模型获取和可选更新。

## 建议讨论顺序（尚未获批实施）

1. 选片：持久入选/淘汰、两图/四图比较、RAW 预览策略。
2. 管理：智能集合、人物纠错、合照中的人物索引。
3. 效率：大图库调度、完全重复复核、离线介质浏览。
4. 视硬件与样片验证：中文语义搜索、视觉相似和清晰度辅助。

实际实施前需确认：电脑配置与累计照片量；平时连拍比例；是否需要跨活动统一同一模特身份；是否经常把库放在移动硬盘；选片标记是否也要恢复到尚未导入的 SD 来源。

## 源码入口

以下固定提交便于复查，不代表已逐行审计两仓库全部代码。

- [Lap 比较与同步视口](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-vite/src/views/ImageViewer.vue)
- [Lap 持久状态与规则查询](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-tauri/src/t_sqlite.rs)
- [Lap 智能相册界面](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-vite/src/components/SmartAlbumEdit.vue)
- [Lap RAW 显示策略](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-tauri/src/t_raw_display.rs)
- [Lap 完全重复检测](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-tauri/src/t_dedup.rs)
- [Lap 缩略图调度](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-vite/src/common/thumbnailScheduler.js)
- [Lap 离线目录回归源码](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-vite/tests/offlineCatalog.test.mjs)
- [Lap 本地 AI](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/src-tauri/src/t_ai.rs)
- [Lap 隐私说明](https://github.com/julyx10/lap/blob/5da205fdf2c04f52ca1982a4390ad3662be3ac65/PRIVACY.md)
- [Immich 人物整理](https://github.com/immich-app/immich/blob/5874fdf7353100322972b06fea2906d16629be20/docs/docs/features/facial-recognition.md)
- [Immich 人脸归属实现](https://github.com/immich-app/immich/blob/5874fdf7353100322972b06fea2906d16629be20/server/src/services/person.service.ts)
- [Immich 重复复核](https://github.com/immich-app/immich/blob/5874fdf7353100322972b06fea2906d16629be20/docs/docs/features/duplicates-utility.md)
- [Immich 搜索](https://github.com/immich-app/immich/blob/5874fdf7353100322972b06fea2906d16629be20/docs/docs/features/searching.md)
- [Immich XMP](https://github.com/immich-app/immich/blob/5874fdf7353100322972b06fea2906d16629be20/docs/docs/features/xmp-sidecars.md)
- [Immich 堆叠实现](https://github.com/immich-app/immich/blob/5874fdf7353100322972b06fea2906d16629be20/server/src/services/stack.service.ts)

本次先借鉴产品思路。若后续直接复用源码，需按 Immich 的 AGPL-3.0 与 Lap 的 GPL-3.0-or-later 分别评估分发要求；模型权重的许可也需单独核实。
