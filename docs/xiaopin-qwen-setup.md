# 小品同学 · 千问适配与切换

本次按阿里云百炼中国内地（北京）适配，默认模型 `qwen-plus`。此文档和代码不表示正式站已切换，真实调用须使用北京地域的有效 API Key 单独验证。

## 配置

在本机创建权限为 0700 的 `secrets` 目录，把百炼北京地域 API Key 单独保存在 `secrets/qwen_api_key.txt`（0600）。不要把密钥写到聊天、源代码、命令参数或 Git。`secrets` 已被 Git 和 Docker 构建排除。

`secrets/qwen.env`（0600）使用下面的非密钥配置：

```dotenv
EMPLOYEE_AI_PROVIDER=qwen
EMPLOYEE_AI_MODEL=qwen-plus
EMPLOYEE_QWEN_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
LOONGJUMP_QWEN_KEY_FILE=secrets/qwen_api_key.txt
```

服务也支持通过服务器环境变量 `DASHSCOPE_API_KEY` 读取千问密钥。Node 优先读取这个变量，再读千问私密文件；Worker 使用 Secret。选择千问时不会复用 OpenAI 密钥，也不会在千问失败时自动请求另一家模型。

北京的原通用域名仍兼容。已有百炼业务空间时，可把 Base URL 配为该空间的 `https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，密钥须属于同一区域和有权空间。服务拒绝非北京官方域名、HTTP、带用户名或密码的 URL、额外端口和查询参数。

使用百炼按量 API 服务的 Key；不要使用仅限编程工具的 Coding Plan/Token Plan 凭据。

## 真实验证

从项目根目录使用 Node 24 或以上执行：

```sh
node --env-file=secrets/qwen.env scripts/check-employee-model.mjs
node --env-file=secrets/qwen.env scripts/check-employee-model.mjs --search
```

第一条只用固定的系统使用问题验证结构化选择。第二条额外验证一次公开网页检索及来源。每次执行会使用百炼额度；不要循环运行。没有密钥时退出码为 2，不发送请求。脚本仅输出模型配置、是否通过、耗时和来源数量，不打印密钥或上游错误正文。

本地验证服务需使用隔离的测试数据库与测试账号，再以同一 env 文件启动 `server/index.mjs`。不要把本地测试指向正式数据库。

## 业务行为

- 手册操作先查已授权的内部指引；需要理解模糊问法时，千问在这些指引中选择，最终步骤仍来自手册。
- 日销售、库存、备货进度、生产建议等沿用内部台账计算和岗位权限。模型只帮助识别查询类型，不接收业务台账，不自行编造经营数字。
- 公开常识与公开检索沿用独立的数据源；千问检索使用能返回来源的 DashScope 原生接口，答案中的引用须对应实际返回的链接。平台政策还检查官方域名。
- 没有密钥、额度不足、超时、返回无效结构或来源缺失时，保留内部手册与台账查询，不把失败内容写成知识答案。
- 前端只收到模型名称、提供方、地域和是否有配置；不会收到 API Key。显示“已配置”不等于已通过真实调用验证。

## 正式切换与回退

2026-12-06 按用户确认将适配代码纳入发布，现有 OpenAI 模型保持不变；本批不配置千问生产密钥、不切换提供方。以后切换前须通过上述两类真实调用及岗位回归，再配置生产加密 Secret、服务只读密钥文件和对应环境变量，部署后验证实际运行版本与浏览器。现有发布通道仅配置 OpenAI Secret，不能只修改模型名称就声称千问已上线。

回退时选择 `EMPLOYEE_AI_PROVIDER=openai`，清除千问模型覆盖并恢复对应 OpenAI 私密文件和配置。OpenAI 默认使用 `gpt-6.2-sol`。如需沿用旧模型，可显式设置 `EMPLOYEE_AI_MODEL=gpt-5.4-mini`。切换后用 `node scripts/check-employee-model.mjs` 验证实际调用。

## 官方依据

- [API 端点和地域](https://help.aliyun.com/zh/model-studio/base-url)
- [地域与 API Key](https://help.aliyun.com/zh/model-studio/regions)
- [结构化输出](https://help.aliyun.com/zh/model-studio/qwen-structured-output)
- [联网搜索、来源及引用](https://help.aliyun.com/zh/model-studio/web-search)

## 本地验收记录 · 2026-11-23

- 基于 `5e1c0012204c6190a9402e555f349ad07435052c`，在独立分支 `codex/xiaopin-qwen-20261123` 适配，未部署正式站。
- 类型检查、Node 构建和 Worker 构建通过。全套共 932 项测试：930 项首次通过，两个 HTTP 测试因沙箱禁止监听本地端口而中断；允许本地监听后这两项均补跑通过，未改动测试断言或业务代码。
- 千问模拟接口覆盖结构化选择、权限、无效输出、取消、额度不足、原生检索来源和失败回退。真实 HTTP 服务验证了账号登录、配置不泄露、客户端无法覆盖模型配置，以及千问密钥缺失时仍可查询内部销售台账。
- 密钥按用户要求稍后填写；检测脚本返回“待配置”，未发出真实模型请求。千问实际服务可用性、实际回答质量及检索时延尚待有效密钥验证。
- 测试日志保存在本地忽略目录 `work/qwen-20261123/`，其中 `full-tests.log` 保留首次环境限制，`http-tests.log` 记录补跑结果。
