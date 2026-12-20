# 单据识别、共享报表和私有素材

本地代码默认关闭第三方服务。启用前需在隔离环境确认账号、资料范围及测试文件。密钥和服务账号私钥只放在服务器静态目录与代码库之外，仅限服务账号读取。操作人员不在聊天、表格或网页中填写密钥。

## 业务入口

| 在哪里打开「识别单据」 | 能带入的字段 | 提交前要核实的内容 |
| --- | --- | --- |
| 印尼订单 → 财务月度对账 → 登记对公收款 | 印尼盾实收金额、银行流水号、交易日期 | 对公账户及真实入账，截图不能证明已收款 |
| 费用申请 → 新增费用申请 | 开票日期、原币、金额、来源编号、商户信息 | 费用用途、归属和结算日，继续走审批 |
| 印尼订单 → 原单发货登记 | 承运商、运单号 | 收件人和实际交接。仓库发货与仓外直转仍分开登记 |
| 采购单编辑 → 展开工厂单据 | 采购订单号、订单日期、单一分配的 SKU 数量 | 供应商、需求分配、装箱、不含税单价。识别出的总金额只供比对 |
| 运输批次 → 目的地到仓登记 | 收货单号、SKU 实收数，批次写入说明 | 到仓凭证与隔离数。多条同 SKU 用带明细编号的导入模板 |
| 印尼订单 → 原单退货 | 客户比对、SKU、数量、凭证编号与行号、日期、原因 | 可退余量、是否实收和可再次销售，办公室留存仍需确认地点和保管人 |

先在本机粘贴文字，或选取一张清晰的 JPG、PNG、WebP 图片（不超过 4 MB）并明确确认将图片交给 Google Vision。未启用或未授权依然能粘贴文字。原图、识别原文和预览字段不写入同步日志。带入后，业务表单原有的草稿与保存规则继续生效。

每次处理一张单、一款商品。使用带标签的中文、印尼语或英文文字，一项一行。多行商品表优先用原 Excel 模板。不能确定的数值、冲突字段会留空或提示核对。日期支持年月日与印尼常用的日月年格式。没有单独的识别置信度承诺。手工修改识别结果后须重新勾选核对。示例使用测试数据。

```text
Nominal: Rp 150.000
No. Referensi: 00123
Tanggal: 10/11/2026
```

应显示 150000 IDR、流水号 00123、2026-11-10。点击「带入表单」后，核对客户、公司账户和原始流水，再按原流程登记。

## Google 只读设置

用服务器环境变量 `LOONGJUMP_DOCUMENTS_FILE` 指定绝对路径。以下仅为关闭状态的示意配置。账号编号使用本系统 users.id。每份表只放允许同一组人查看的数据，授权覆盖整个文件及其中工作表，不能靠隐藏行、列或工作表隔离数据。

```json
{
  "serviceAccountFile": "/private/example/google-service-account.json",
  "vision": {"enabled": false, "readers": ["finance-user-id"]},
  "drive": {
    "enabled": false,
    "automatic": false,
    "reports": [
      {"key":"bank_id","fileId":"replace_bank_id","label":"印尼对公收款","target":"bank","readers":["finance-user-id"]},
      {"key":"supplier","fileId":"replace_supplier_id","label":"供应商成品","target":"factoryStock","readers":["supply-user-id"]},
      {"key":"arrival","fileId":"replace_warehouse_id","label":"仓库实收","target":"receipt","readers":["warehouse-user-id"]},
      {"key":"id_sales","fileId":"replace_sales_id","label":"印尼店铺销售","target":"sales","readers":["operator-user-id"],"site":"印尼","channel":"Shopee"}
    ]
  }
}
```

- 打开相应 Google API，仅向服务账号共享必要报表的读取权限。服务端按用途分别申请 [服务账号令牌](https://developers.google.com/identity/protocols/oauth2/service-account)。识别使用 [Vision 文档文字识别](https://cloud.google.com/vision/docs/ocr)，启用后仅名单内且有资料权限的账号能送图。每账号每分钟最多 8 次。不要提交无关客户、银行卡或个人信息。
- 在原「表格导入」或「流水对账 → 导入流水」中选 Google Drive。系统用 [Drive 文件读取](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get) 检查权限和版本，CSV、XLS、XLSX 直接读取，原生表格按 [Google 表格导出格式](https://developers.google.com/workspace/drive/api/guides/ref-export-formats) 转为 XLSX。每份最多 4 MB，最多配置 50 份。必须遵循目标表单模板。文件哈希校验通过后进入原预览，原流程决定是否保存。
- 管理员可查看全部配置表。其他员工须在文件名单内，运营另须符合国家和平台。银行、开时和广告流水分别用 `bank`、`ksher`、`ads`，仅供管理员和总部财务。成本模板还需有读写成本账册的权限，普通复核人不能导入成本。其他模板见 `lib/tabular-import.mjs` 的 IMPORT_SCHEMAS。受限财务及无资料权限的岗位继续用原入口。
- `automatic` 打开时服务启动约一分钟后检查一次，此后每 30 分钟读取。只读最新文件，最多在当前进程中缓存六份，版本未变时复用内容。每次点读取都会重新核验下载权限。下载中途版本变化、权限撤销或网络失败时停止，不沿用旧文件。读取成功不代表已经导入。防止同一笔业务重复处理仍以目标表单的凭证、单号和规则为准。
- `document_sync_events` 仅记时间、来源标记、版本、摘要、结果和操作人等元数据。定时读取成功且版本未变的日志最多每六小时补记一次，人工读取及失败单独记录。核对来源时用配置的文件 key、用途和页面最近检查时间定位。

## R2 私有素材

沿用分销产品素材的 SKU 色款和店铺授权。设置 `LOONGJUMP_R2_FILE` 指向私有 JSON 文件，配置后重启本地服务。已使用原 MATERIALS_S3 配置的环境可以继续用原有设置。显式指定了 R2 文件却未启用或配置无效时签发保持关闭。

```json
{"enabled":false,"accountId":"","bucket":"","accessKey":"","secretKey":""}
```

按 [Cloudflare R2 的 S3 接口](https://developers.cloudflare.com/r2/api/s3/api/) 配置私有桶和仅限该桶的凭据，按实际前端域名和预签名请求配置跨域规则。管理员点「检查私有桶连接」只执行 HEAD。之后还要在隔离桶验证图片、视频上传、审核、授权店铺可下载、未授权店铺被拒及撤回。连接检查不验证桶是否公开、浏览器跨域或写权限。素材对象需另做备份，数据库备份不能恢复外部对象。
