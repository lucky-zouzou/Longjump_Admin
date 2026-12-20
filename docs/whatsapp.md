# 印尼批发 WhatsApp 客户跟进

入口在「订单与客户 → 印尼订单 → WhatsApp」。默认关闭外部收发，可查看自己的客户、跟进建议和报价预览。本次验证均使用本地测试库及模拟回执，没有给客户发送消息。

## 销售使用

1. 印尼销售只看到自己名下的启用客户和已分配询盘，管理员可以查看和分配。印尼手机号会统一为 628 开头。多个客户共用同一号码时，管理员先核对档案，系统暂停联系。未匹配号码的来信会进入询盘池，管理员通过「查看询盘」分配给印尼销售，核实业务类型，补齐客户资料。修改资料中的号码无法把旧消息转到新号码。
2. 按待回复、应收、询盘、30 天未复购、常购款有货等条件查找。上次成交和常购商品来自当前账号可见的有效订单，已扣除退货。寄售按已售记录计算。应收是已出库应收，不表示逾期。印尼语建议只生成草稿，销售核对后再用。
3. 记录客户授权及依据。收到 STOP、berhenti、退订等独立指令时，系统撤销当前授权。对其他形式的拒绝要手动登记退订。客户来信不会直接视为同意营销。按 [WhatsApp 商务政策](https://whatsappbusiness.com/policy/)，最后一条客户消息超过 24 小时后，只可发送已核准的模板。系统对窗口内发送也要求记录授权。若无适用模板，等客户来信再继续。
4. 选择印尼语文字、订单状态通知，或最多 15 个有货、有核准报价和主图的 SKU。服务端复查数量、标准价、版本、主图和订单归属。带图文件使用印尼语 Excel，保留商品原名，附单价和数量，消息注明合计未含运费。最低价、成本、内部存储地址均不写入文件。主图应为客户可见的 JPEG 或 PNG，合计不超过 16 MB。请先确认图片本身没有内部信息和敏感元数据。
5. 每次发送前核对收件人、授权范围及预览，并单独确认。预览 10 分钟有效，失效、撤价、缺货或退订均需重新核对。受理、已发出、送达、已读分别记录。若发送结果待查，先核对回执，避免重复发送。回调失败不会触发自动重发。
6. 客户明确确认款式和数量后，填写确认依据，选择「带入订单草稿」。新询盘先转为客户。确认替换明细后按正常订单流程审批，带入草稿不占库存，也不会发货或确认收款。原询盘转客户后可追溯对应订单。

「已报价未下单」单独列出有已发出、已送达或已读回执的报价，以及询盘里明确登记的已报价记录。预览、仅受理与发送失败均不算已发出。按最近一次报价及后续订单匹配，客户有多条询盘时仅关联这份报价对应的原询盘。按客户档案直接报价的，不猜测询盘归属。

## 管理员接入

- 使用项目迁移 0119 建立收发流水。仅在 Node 服务端配置绝对路径环境变量 `LOONGJUMP_WHATSAPP_FILE`，指向仅服务账号可读的私有 JSON，禁止放入静态目录、代码仓库或聊天。移除环境变量或设置 `enabled` 为 `false` 可关闭接入。未接入时记录的本地备注和预览与企业号码隔离。
- 先开接收，保持 `allowSend` 为 `false`。在 Meta 应用中为 WhatsApp Business Account 订阅 messages，回调路径为 `/api/whatsapp/webhook`。GET 使用独立的 verifyToken 验证，POST 通过 appSecret 校验原始请求体的 X-Hub-Signature-256，并核对企业账号和接收号码 ID。按 [Meta 官方验签示例](https://github.com/fbsamples/whatsapp-api-examples/blob/main/signature-validation-with-webhooks-payloads/app.py)保留原始字节，代理访问日志须隐藏验证令牌及查询串。
- 接收配置中的 `wabaId` 与 `phoneNumberId` 均为数字字符串。appSecret 与 verifyToken 应独立且各至少 16 个字符。测试号码验证回调、重复送达、分配、同号冲突和退订后，再用 Meta 应用支持的 API 版本及具备发送权限的访问令牌启用发送。发送采用 [Meta 媒体上传](https://www.postman.com/meta/whatsapp-business-platform/request/q3rsuse/upload-image)及[按媒体 ID 发送文件](https://www.postman.com/meta/whatsapp-business-platform/request/zjtbdpz/send-document-message-by-id)。
- 模板可省略。当前仅支持一条已在 Meta 核准、无变量的印尼语文本模板。管理员须核对模板名、语言和正文与 Meta 完全一致。模板停用或被撤销时移除 template 配置。
- 业务接口 `/api/whatsapp` 通过员工登录会话鉴权。仅支持印尼手机号码，来信附件只记录类型及可用说明，最近 80 条沟通记录可在当前页面查阅。发送状态需要企业账号回调才能更新。实际开通、模板审核、账号权限及真实设备验收仍待完成。

以下为关闭状态的配置结构，示例中的占位值不可用于生产。

```json
{
  "enabled": false,
  "allowSend": false,
  "wabaId": "<business-account-id>",
  "phoneNumberId": "<phone-number-id>",
  "verifyToken": "<private-verification-token>",
  "appSecret": "<meta-app-secret>",
  "accessToken": "<private-system-user-token>",
  "apiVersion": "<supported-version>",
  "template": {
    "name": "<approved-template-name>",
    "language": "id",
    "body": "<approved-static-body>",
    "approved": true
  }
}
```

本地回归可执行 `node --test tests/whatsapp-sales.test.mjs tests/website-leads.test.mjs tests/wholesale-quote*.test.mjs`。
