# 全站工作区 UI 精简与交互验收

日期：2026-12-02。分支：codex/finance-sales-dashboard-20261202，基线 f62a3cb。

## 范围与状态

本轮在公司销售看板的本地开发版本上统一工作区视觉与交互。仅在本机隔离数据中验收，尚未发布；不改正式业务记录，不操作真实审批、核销、库存或对外通知。

- 统一暖白背景、深绿色导航、低对比边框、标题层级、表格密度、表单控件和主次按钮；减少厚重阴影及重复装饰。
- 精简总览、财务、国内及印尼分销、BD 寄样、TikTok 内容、月度计划、补货、人员、商品、经营复盘等工作区的品牌眉题、口号及重复说明。
- 次要规则收进可展开的“说明”，动态状态、数据缺口、审批及放货条件、库存边界、财务口径仍可查看。缺报和缺汇率继续显示，缺失不当零。
- 侧栏搜索支持 Cmd/Ctrl+K、斜杠、Escape 清空、单个匹配项 Enter 进入。移动端搜索可打开菜单并定位输入框；已有未保存表单拦截保留。
- 长只读表格限制内部滚动高度并固定表头；输入表格不套用该滚动规则。Tab 导航采用下划线，补齐主按钮样式标签的选中状态。
- 调整移动端标题左对齐、顶部工具栏高度、空态留白、说明触控高度和底部导航安全距离；低动态效果偏好下关闭新增入场动画及平滑定位。
- 公司销售看板继续区分销售、净回款、应收和寄样费用；BD 累计归因结果不重复计入销售。旧月份请求中止后不能覆盖当前月份数据。

## 验证

1. 33 项 UI / 岗位 / 导航 / 工作区回归通过：marketing-samples-ui、navigation-sections、role-workplace、workspace-upgrade、workspace-loading、workspace-handoffs。
2. 13 项内容罗盘及报表删除回归通过：content-platform-report-delete、content-compass。本轮合计 46 项全部通过。
3. TypeScript 检查、Node 服务生产构建、备份清单检查及 git diff --check 通过。预览服务使用 server/build.mjs 生成的 dist-node，已重启并核对最终构建。
4. 针对修改的既有文件按文件和规则比较 ESLint 基线，仍有原有 168 条诊断，未新增该比较范围内的诊断；新增 ContextHelp 和公司销售看板文件的定向检查通过。未将已有全仓 lint 问题宣称为全部清零。
5. 使用本地合成数据的管理员、总部财务、BD、运营账号走查主要页面：总览、公司销售看板、成本利润、国内分销、月度计划、内容中心、营销寄样、销售导入、广告趋势及个人考勤。
6. 浏览器验证搜索快捷键、单结果跳转、移动端更多菜单、说明展开、报表标签、MCN 申请表开启和关闭、空表单必填校验、中印尼语切换；空表单提交被阻止，没有创建模拟申请以外的真实记录。
7. 桌面 1440 × 900 / 1280 × 800，移动端 390 × 844 检查。财务、寄样和考勤页面移动端 documentElement.scrollWidth 为 390，无页面整体横向溢出。最终构建再次核对广告、考勤、月度计划及财务看板。
8. 财务看板合成验收值保持：已登记销售 ¥65,264、净回款 ¥400、待收款 ¥190、寄样费用 ¥8；缺金额及缺汇率提示仍在。数值不是公司真实经营数据。

此次覆盖共享视觉系统和主要岗位路径，不等同于逐项运行全站所有业务交易；生产账号和真实数据结果须在发布后另行核对。

## 本地复验

```sh
node --test tests/marketing-samples-ui.test.mjs tests/navigation-sections.test.mjs tests/role-workplace.test.mjs tests/workspace-upgrade.test.mjs tests/workspace-loading.test.mjs tests/workspace-handoffs.test.mjs
node --test tests/content-platform-report-delete.test.mjs tests/content-compass.test.mjs
node node_modules/typescript/bin/tsc --noEmit
node server/build.mjs
node scripts/backup-manifest.mjs --check
git diff --check
```

预览：http://127.0.0.1:57363/?page=finance-sales 。预览数据库位于 work/finance-preview，仅用于隔离验收。
