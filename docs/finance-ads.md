# Shopee 广告消耗对账

## 财务怎样使用

每个广告店铺每天一行。系统将 Shopee 店铺 ID 与千易店铺 ID 一一绑定，按原币登记。充值、余额和付款在资金台账处理。这里只接收广告实际消耗。

1. 总部财务或管理员进入「财务中心 → 费用与付款 → 业务台账 → 流水对账 → Shopee 广告」，也可从店铺实际费用点击「导入广告消耗」。没有开通接口时可下载模板，填入广告账户 ID、千易店铺 ID、报表日期、原币和实际消耗，可附报表编号与凭据。日期填 `YYYY-MM-DD`，金额以原币元填写，最多两位小数。请保留编号前导零。
2. 对照店铺、日期和广告报表。接口覆盖 [Shopee CPC 广告](https://docs.supermetrics.com/docs/shopee-ads-connection-guide)。同店当日另有未包含的投放时，请在「店铺实际费用登记与复核」登记完整账单，避免把部分消耗当成整店费用。
3. 确认完整后登记。每批最多 15 条，每条独立保存。成功项进入待复核，失败项按提示核对后单独重试。已有相同来源编号、店铺、日期、币种及金额的原单可直接关联，不会再多记一笔费用。
4. 另一位总部财务或管理员点击对应行的「店铺费用」，进入店铺经营核算并展开「店铺实际费用登记与复核」，按账期核对后独立复核。仅当所查期间覆盖完整、汇率齐备，经营核算才会计入广告实际费用。该流程不生成付款、销售记录或 SKU 费用分摊。

| 待核情况 | 处理 |
| --- | --- |
| 某天未返回 | 留空等待重取。只有原报表明确返回 `0` 才记零，不能凭空补齐。 |
| 店铺停用、运营名单未核定、非 Shopee、原币不符 | 核对千易店铺 ID、当日生效的运营名单和广告账号。禁止按相似店名或站点猜测。 |
| 已有覆盖该日期的周账单或月账单 | 检查原账单，必要时修订。避免叠加日账单。 |
| 同一广告账户同一天的金额发生变化 | 系统报告冲突，保留原凭据。尚未登记的错误行可先排除再更正导入。已登记的费用从原单修订并重新独立复核。 |
| 账期已关闭 | 禁止继续登记该期间费用，按既有财务关账流程处理。 |

## 服务端配置

默认关闭。本地实现使用模拟数据验证，未接入真实授权。启用需要 [Supermetrics API 许可与密钥](https://docs.supermetrics.com/apidocs/authentication) 和已授权的单店普通 Shopee 账号。按 [官方连接指南](https://docs.supermetrics.com/docs/shopee-ads-connection-guide) 在 Supermetrics Hub 连接，选择 CPC Ads，按店铺分别建立查询。店铺主账号或子账号不适用。

将 `LOONGJUMP_FINANCE_FEEDS_FILE` 指向只供服务端读取的私有 JSON 文件绝对路径，放在代码仓库和静态目录之外。已有配置时只合并 `ads` 数组，`automatic` 是所有来源共用的开关。以下示例使用虚构编号，两个开关都关闭。

```json
{
  "automatic": false,
  "ads": [
    {
      "enabled": false,
      "accountId": "42",
      "shopId": "SHOP_A",
      "currency": "IDR",
      "queryUrl": "https://api.supermetrics.com/enterprise/v2/query/data/json?json=%7B%22ds_id%22%3A%22SPAD%22%2C%22ds_accounts%22%3A%22shop_42%22%7D",
      "apiKey": ""
    }
  ]
}
```

- `accountId` 对应 Shopee 返回的 `store_id`，`shopId` 对应千易店铺 ID。二者均用字符串。每个广告账户、千易店铺各限一个启用配置。
- `currency` 按原报表填 `IDR`、`MYR`、`PHP`、`THB` 或 `VND`。查询取店铺原币，不换汇。入账前会同时核对千易币种和所在国家。
- `queryUrl` 使用 [官方 GET JSON 查询格式](https://docs.supermetrics.com/apidocs/making-requests)。上例解码后的参数为 `{"ds_id":"SPAD","ds_accounts":"shop_42"}`。将 `shop_42` 替换为单个 Supermetrics 数据源账号标识。只接受 [Shopee Ads 数据源 SPAD](https://docs.supermetrics.com/apidocs/data-sources)，拒绝其他目标地址、短链接和重定向。
- `apiKey` 留在服务端。如查询链接已含密钥，可省略该字段。请求通过授权头发送密钥。不要把查询链接或密钥复制到报表、聊天或客户端配置中。
- 程序重新构建整店查询，只请求 [日期、店铺 ID 和实际消耗](https://docs.supermetrics.com/docs/shopee-ads-fields) 三个字段 `date,store_id,expense`，不转发原链接中的筛选、分组和汇率设置。按 [官方查询响应](https://docs.supermetrics.com/apidocs/query-data-3) 检查成功状态，遇到抽样、分页、店铺不符、重复日期或金额无效时拒绝该来源本次结果。
- 先单独把目标店铺 `enabled` 设为 `true`，保留 `automatic: false` 以便授权人员手动核对。确认店铺、原币和整店覆盖后再按需开启自动读取。自动读取只写入待核对列表。
- 调度器按 UTC+7 回查最近 3 个完整日。成功后约 6 小时再查，缺天、冲突或失败后约 1 小时再试。缺失日期计入 `missingDays`，完全无行的来源另计入 `empty`。超出回查窗口的旧账可以使用文件模板补录。

## 本地验证

使用 Node.js 24+，仅使用模拟 HTTP 响应和内存数据库。

```sh
node --test tests/finance-ads*.test.mjs tests/finance-feed-ads-bridge.test.mjs tests/closure-repair.test.mjs tests/operating-finance.test.mjs tests/shop-finance-bridge.test.mjs
```
