import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { defaultModelId } from '../widget-settings-store.mjs'
import { generation } from '../whale-plugins.mjs'
import {
  preciseMoney, addMoney, sumMoney, beijingDay, dayOffset,
  observeBalance, balanceSummary, daySummary, accountingDays, reconcileBalance,
} from '../accounting.mjs'

export function widget({
  ctx,profile,usageStore,activePlugin,registerRoute,disposers,subagentSessions,subagentMuteOn,
  readBody,readBodyMax,readSizeConfig,normalizeUsageMode,loadBubbleConfig,writeBubbleConfig,
  DSH_HOME,DATA_CANDIDATES_TAIL,BUILD_VERSION,VERSION_LABEL,JSON_HEADERS,
}) {
  // 模型注册表保存配置，密钥由 DSH 凭据服务管理。
  const API_FILE_CANDIDATES = [
    path.join(DSH_HOME, '.dshw-api.json'),
    path.join(DSH_HOME, 'profiles', 'web', '.dshw-api.json'),
    DATA_CANDIDATES_TAIL[0] + '.dshw-api.json',
    DATA_CANDIDATES_TAIL[1] + '.dshw-api.json',
  ]
  const API_BUILTIN_ID = defaultModelId
  const {files:USAGE_FILE_CANDIDATES,readUsageLedger,writeUsageLedger}=usageStore
  const {readUsageSettings,writeUsageSettings}=usageStore.preferences({listModels:()=>readApiRegistry().models,modelUsage:apiUsageRaw})
  // 「充值 / 余额校正」只属于固定的 DeepSeek（内置）：模型条目下发 canAdjustBalance，路由层再校验一次。
  // 新增厂商模板 / 手动新增的同名模型 / Kimi 等其它厂商都不会继承这个能力。
  function canAdjustBuiltinBalance(model) {
    return !!(model && model.id === API_BUILTIN_ID && model.builtin === true && model.provider === 'deepseek')
  }
  // 余额字段支持嵌套路径和缩放系数，显示顺序按中英文名称统一排序。
  const TPL_PINYIN_INITIAL = { 阿: 'a', 百: 'bai', 本: 'ben', 硅: 'gui', 火: 'huo', 阶: 'jie', 魔: 'mo', 腾: 'teng', 讯: 'xun', 智: 'zhi', 自: 'zi' }
  function tplSortKey(name) {
    const s = String(name || '').trim()
    if (!s) return ''
    const py = TPL_PINYIN_INITIAL[s.slice(0, 1)]
    return py || s.toLowerCase()
  }
  const API_TEMPLATES = {
    deepseek: {
      name: 'DeepSeek', currency: 'CNY', keyRef: 'DEEPSEEK_API_KEY', builtin: true,
      balance: { url: 'https://api.deepseek.com/user/balance', auth: 'Bearer {key}', json: { remaining: 'balance_infos[0].total_balance' } },
    },
    openrouter: {
      name: 'OpenRouter', currency: 'USD', keyRef: 'OPENROUTER_API_KEY',
      balance: { url: 'https://openrouter.ai/api/v1/credits', auth: 'Bearer {key}', json: { total: 'data.total_credits', used: 'data.total_usage' } },
    },
    siliconflow_cn: {
      name: '硅基流动（CN）', currency: 'CNY', keyRef: 'SILICONFLOW_API_KEY', noBalanceApi: true,
      // 此模板只探测模型服务的可用性。
      apiNote: '官方已下线 /user/info 余额接口（2026-08-14 起停止服务；公告称后续会提供替代 API，暂未上线）→ 余额显示「—」，今日已用按会话事件估算；「测试连通性」用 /v1/models 验证 key',
      matchIds: ['siliconflow', 'Qwen', 'deepseek-ai'],
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
      probeUrl: 'https://api.siliconflow.cn/v1/models',
    },
    siliconflow_en: {
      name: '硅基流动（EN）', currency: 'USD', keyRef: 'SILICONFLOW_API_KEY', noBalanceApi: true,
      // 同国内站：余额接口已停止服务。注意国际站文档 docs.siliconflow.com 至今仍挂着 Retrieve user info 页
      //（文档未同步），不能据此认为接口可用 —— 以国内官方公告为准。
      apiNote: '同国内站：/user/info 余额接口已停止服务（国际站文档尚未同步）→ 余额「—」，今日已用按会话事件估算',
      matchIds: ['siliconflow', 'Qwen', 'deepseek-ai'],
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
      probeUrl: 'https://api.siliconflow.com/v1/models',
    },
    moonshot: {
      // 大陆站余额按人民币返回，包含充值和代金券。
      name: 'Kimi / Moonshot（CN）', currency: 'CNY', keyRef: 'MOONSHOT_API_KEY', matchIds: ['moonshot', 'kimi'],
      balance: { url: 'https://api.moonshot.cn/v1/users/me/balance', auth: 'Bearer {key}', json: { remaining: 'data.available_balance' } },
      probeUrl: 'https://api.moonshot.cn/v1/models',
    },
    moonshot_intl: {
      // 国际站是独立账号体系（key 不通用），余额按美元计
      name: 'Kimi / Moonshot（国际）', currency: 'USD', keyRef: 'MOONSHOT_INTL_API_KEY',
      balance: { url: 'https://api.moonshot.ai/v1/users/me/balance', auth: 'Bearer {key}', json: { remaining: 'data.available_balance' } },
      probeUrl: 'https://api.moonshot.ai/v1/models',
    },
    stepfun: {
      name: '阶跃星辰 StepFun', currency: 'CNY', keyRef: 'STEPFUN_API_KEY', matchIds: ['stepfun', 'step-'],
      balance: { url: 'https://api.stepfun.com/v1/accounts', auth: 'Bearer {key}', json: { remaining: 'balance' } },
    },
    novita: {
      name: 'Novita AI', currency: 'USD', keyRef: 'NOVITA_API_KEY', matchIds: ['novita'],
      balance: { url: 'https://api.novita.ai/v3/user/balance', auth: 'Bearer {key}', json: { remaining: 'availableBalance', scale: 0.0001 } },
    },
    volcengine_ark: {
      name: '火山方舟 Ark', currency: 'CNY', keyRef: 'ARK_API_KEY', noBalanceApi: true,
      // 方舟没有「用 API key 查余额」的接口（余额/用量属于火山引擎 AK/SK 签名的 OpenAPI）。实测：/api/v3/models → 200（探活可用）；/api/v3/balance → 404（无余额接口，确认）。
      apiNote: '余额/用量需火山引擎 AK/SK 签名的 OpenAPI（或控制台）→ 余额「—」，今日已用按会话事件估算；探活用 /api/v3/models（实测可用）',
      matchIds: ['doubao', 'ep-'],
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
      probeUrl: 'https://ark.cn-beijing.volces.com/api/v3/models',
    },
    // —— 订阅额度（Coding Plan）模板：kind='quota'，语义是"窗口用量% + 重置时间"，不是钱 ——
    // 注意：这些接口只对「订阅套餐」账号有效。买 Token 包（资源包）的账号查不到额度
    // （智谱会返回「当前用户不存在coding plan」），那种情况用模型菜单里的
    // 「额度（订阅/资源包）」按会话 token 自动统计。
    zhipu_glm_coding: {
      name: '智谱 GLM Coding Plan（订阅）', currency: 'CNY', keyRef: 'ZHIPU_API_KEY', kind: 'quota',
      quota: {
        url: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
        auth: '{key}', // 此额度接口使用原始授权值。
        json: {
          level: 'data.level',
          windows: [
            { key: 'rolling', label: '5h', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 3 }, percent: 'percentage', resetAt: 'nextResetTime' },
            { key: 'weekly', label: '周', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 6 }, percent: 'percentage', resetAt: 'nextResetTime' },
          ],
        },
      },
      probeUrl: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    },
    kimi_coding: {
      name: 'Kimi Coding（订阅）', currency: 'CNY', keyRef: 'KIMI_CODING_KEY', kind: 'quota',
      quota: {
        url: 'https://api.kimi.com/coding/v1/usages',
        auth: 'Bearer {key}',
        json: { remain: 'usage.remaining', total: 'usage.limit', resetAt: 'usage.resetTime' },
      },
      probeUrl: 'https://api.kimi.com/coding/v1/usages',
    },
    minimax_coding: {
      name: 'MiniMax Coding（订阅）', currency: 'CNY', keyRef: 'MINIMAX_API_KEY', kind: 'quota',
      quota: {
        url: 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains',
        auth: 'Bearer {key}',
        json: {
          remainPct: 'model_remains[0].current_interval_remaining_percent',
          weeklyRemainPct: 'model_remains[0].current_weekly_remaining_percent',
          resetAtMs: 'model_remains[0].end_time',
        },
      },
      probeUrl: 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains',
    },
    // OpenCode Go 使用 Bearer 认证，返回 rolling、weekly、monthly 三个窗口的已用百分比和重置时间。
    opencode_go: {
      name: 'OpenCode Go（订阅）', currency: 'USD', keyRef: 'OPENCODE_GO_API_KEY', kind: 'quota',
      quota: {
        url: 'https://opencode.ai/zen/go/v1/usage',
        auth: 'Bearer {key}',
        json: {
          windows: [
            { key: 'rolling', label: '5h', percent: 'usage.rolling.percent', resetAt: 'usage.rolling.resetsAt' },
            { key: 'weekly', label: '周', percent: 'usage.weekly.percent', resetAt: 'usage.weekly.resetsAt' },
            { key: 'monthly', label: '月', percent: 'usage.monthly.percent', resetAt: 'usage.monthly.resetsAt' },
          ],
        },
      },
      probeUrl: 'https://opencode.ai/zen/go/v1/usage',
    },
    openai_compat: {
      name: 'OpenAI 兼容中转站', currency: 'USD', keyRef: 'CUSTOM_API_KEY', needsBaseUrl: true,
      // OneAPI / New API 一类网关的经典账单接口：额度(美元) + 已用(美分)
      balance: {
        url: '{base}/v1/dashboard/billing/subscription', auth: 'Bearer {key}', json: { total: 'hard_limit_usd' },
        usage: { url: '{base}/v1/dashboard/billing/usage', auth: 'Bearer {key}', json: { used: 'total_usage', scale: 0.01 } },
      },
    },
    custom: {
      name: '自定义 HTTP', currency: 'CNY', keyRef: 'CUSTOM_API_KEY',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    // —— Codex 模式（第一期：本地会话统计）——
    // 不查余额、不联网、不用凭据：直接读 ~/.codex/sessions 的 rollout-*.jsonl 统计 token。
    // 好处：能覆盖「不在 DSH 里跑」的 Codex 使用；坏处：只有 token，没有金额（费用另由余额/额度口径处理）。
    codex: {
      name: 'Codex（本地会话）', currency: 'CNY', keyRef: '', kind: 'codex',
      balance: { url: '', auth: '', json: { remaining: '' } },
    },
    // 补齐「官方没有用 API key 查余额的接口」的常用厂商 =================作用：① 选完自动填好 凭据名 / 币种 / 事件匹配(matchIds) / 探活地址 ②「测试连通性」可验证 key③ 余额显示「—」，今日已用按本机会话事件估算（noBalanceApi + apiNote 会显示在面板提示里）。说明：probeUrl 一律用各家的 OpenAI 兼容 /v1/models（官方文档形态，能否通过取决于 key 权限）。
    openai: {
      name: 'OpenAI', currency: 'USD', keyRef: 'OPENAI_API_KEY', noBalanceApi: true,
      apiNote: '官方已下线 billing 余额接口，没有「用 API key 查余额」的公开接口（只能看控制台）→ 余额「—」，今日已用按会话事件估算',
      matchIds: ['gpt', 'o1-', 'o3-', 'o4-', 'chatgpt'],
      probeUrl: 'https://api.openai.com/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    anthropic: {
      name: 'Anthropic Claude', currency: 'USD', keyRef: 'ANTHROPIC_API_KEY', noBalanceApi: true,
      // Anthropic 使用 x-api-key 和版本头。
      apiNote: '官方无余额接口（余额/用量见控制台，或按会话 token 估算）。探活走 /v1/models：需要 x-api-key + anthropic-version 两个请求头（模板已预置）',
      matchIds: ['claude'],
      balance: { url: '', auth: 'x-api-key:{key};anthropic-version:2023-06-01', json: { remaining: '' } },
      probeUrl: 'https://api.anthropic.com/v1/models',
    },
    gemini: {
      name: 'Google Gemini', currency: 'USD', keyRef: 'GEMINI_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口（配额只在 AI Studio / Cloud 控制台）→ 余额「—」，今日已用按会话事件估算；探活用 ?key= 形式',
      matchIds: ['gemini'],
      probeUrl: 'https://generativelanguage.googleapis.com/v1beta/models?key={key}',
      balance: { url: '', auth: '', json: { remaining: '' } },
    },
    xai: {
      name: 'xAI Grok', currency: 'USD', keyRef: 'XAI_API_KEY', noBalanceApi: true,
      apiNote: '官方无公开的余额查询接口（额度在 console.x.ai）→ 余额「—」，今日已用按会话事件估算',
      matchIds: ['grok'],
      probeUrl: 'https://api.x.ai/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    groq: {
      name: 'Groq', currency: 'USD', keyRef: 'GROQ_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口（免费额度/速率在控制台看）→ 余额「—」，今日已用按会话事件估算',
      matchIds: ['llama', 'mixtral', 'qwen', 'deepseek', 'gemma', 'whisper'],
      probeUrl: 'https://api.groq.com/openai/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    mistral: {
      name: 'Mistral AI', currency: 'USD', keyRef: 'MISTRAL_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['mistral', 'codestral', 'magistral', 'pixtral', 'ministral'],
      probeUrl: 'https://api.mistral.ai/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    together: {
      name: 'Together AI', currency: 'USD', keyRef: 'TOGETHER_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['meta-llama', 'Qwen', 'deepseek', 'mistralai', 'nvidia'],
      probeUrl: 'https://api.together.xyz/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    fireworks: {
      name: 'Fireworks AI', currency: 'USD', keyRef: 'FIREWORKS_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['accounts/fireworks', 'llama-v3', 'qwen'],
      probeUrl: 'https://api.fireworks.ai/inference/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    deepinfra: {
      name: 'DeepInfra', currency: 'USD', keyRef: 'DEEPINFRA_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['meta-llama', 'Qwen', 'deepseek'],
      probeUrl: 'https://api.deepinfra.com/v1/openai/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    cerebras: {
      name: 'Cerebras', currency: 'USD', keyRef: 'CEREBRAS_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['llama', 'qwen'],
      probeUrl: 'https://api.cerebras.ai/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    dashscope: {
      name: '阿里云百炼（通义千问）', currency: 'CNY', keyRef: 'DASHSCOPE_API_KEY', noBalanceApi: true,
      apiNote: '云厂商：余额/账单要走阿里云 AK/SK 的 OpenAPI（或控制台），API key 查不到 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['qwen', 'qwq', 'qvq'],
      probeUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    qianfan: {
      name: '百度千帆（文心）', currency: 'CNY', keyRef: 'QIANFAN_API_KEY', noBalanceApi: true,
      apiNote: '云厂商：余额/账单要走百度云 AK/SK（或控制台），API key 查不到 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['ernie'],
      probeUrl: 'https://qianfan.baidubce.com/v2/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    hunyuan: {
      name: '腾讯混元', currency: 'CNY', keyRef: 'HUNYUAN_API_KEY', noBalanceApi: true,
      apiNote: '云厂商：余额/账单要走腾讯云 SecretId/Key（或控制台），API key 查不到 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['hunyuan'],
      probeUrl: 'https://api.hunyuan.cloud.tencent.com/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    spark: {
      name: '讯飞星火', currency: 'CNY', keyRef: 'SPARK_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口（额度在控制台）→ 余额「—」，今日已用按会话事件估算',
      matchIds: ['spark', 'generalv', '4.0ultra'],
      probeUrl: 'https://spark-api-open.xf-yun.com/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    modelscope: {
      name: '魔搭 ModelScope', currency: 'CNY', keyRef: 'MODELSCOPE_API_KEY', noBalanceApi: true,
      apiNote: '官方无余额接口 → 余额「—」，今日已用按会话事件估算',
      matchIds: ['Qwen', 'deepseek', 'MiniMax', 'glm'],
      probeUrl: 'https://api-inference.modelscope.cn/v1/models',
      balance: { url: '', auth: 'Bearer {key}', json: { remaining: '' } },
    },
    ollama: {
      name: '本地模型（Ollama / LM Studio）', currency: 'CNY', keyRef: '', noBalanceApi: true, needsBaseUrl: true,
      apiNote: '本地推理没有余额概念 → 余额「—」；填好 Base URL（如 http://127.0.0.1:11434/v1）后按会话事件统计 token',
      matchIds: ['llama', 'qwen', 'gemma', 'deepseek', 'mistral', 'phi'],
      probeUrl: '{base}/v1/models',
      balance: { url: '', auth: '', json: { remaining: '' } },
    },
    zhipu_glm_coding_intl: {
      name: '智谱 GLM Coding Plan（国际 z.ai）', currency: 'USD', keyRef: 'ZHIPU_INTL_API_KEY', kind: 'quota',
      quota: {
        url: 'https://api.z.ai/api/monitor/usage/quota/limit',
        auth: '{key}', // 与国内站一样不带 Bearer与国内站同一套 `data.limits[]` 结构（见 zhipu_glm_coding 的注释），一并按 type+unit 选条目
        json: {
          level: 'data.level',
          windows: [
            { key: 'rolling', label: '5h', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 3 }, percent: 'percentage', resetAt: 'nextResetTime' },
            { key: 'weekly', label: '周', pick: { list: 'data.limits', types: ['TOKENS_LIMIT', 'CREDIT_LIMIT'], unit: 6 }, percent: 'percentage', resetAt: 'nextResetTime' },
          ],
        },
      },
      probeUrl: 'https://api.z.ai/api/monitor/usage/quota/limit',
    },
    minimax_coding_intl: {
      name: 'MiniMax Coding（国际）', currency: 'USD', keyRef: 'MINIMAX_INTL_API_KEY', kind: 'quota',
      quota: {
        url: 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains',
        auth: 'Bearer {key}',
        json: {
          remainPct: 'model_remains[0].current_interval_remaining_percent',
          weeklyRemainPct: 'model_remains[0].current_weekly_remaining_percent',
          resetAtMs: 'model_remains[0].end_time',
        },
      },
      probeUrl: 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains',
    },
  }
  // 每轮消耗 seq 持久化文件：避免插件热重载后 seq 归零导致页面把新轮次误判为旧轮次吞掉
  const TURN_FILE_CANDIDATES = [
    path.join(DSH_HOME, '.dshw-turn.json'),
    path.join(DSH_HOME, 'profiles', 'web', '.dshw-turn.json'),
    DATA_CANDIDATES_TAIL[0] + '.dshw-turn.json',
    DATA_CANDIDATES_TAIL[1] + '.dshw-turn.json',
  ]
  const BALANCE_URL = 'https://api.deepseek.com/user/balance'
  const BALANCE_TTL_MS = 25000
  // 账号接口超时须短于前端的请求期限。
  const ACCOUNT_FALLBACK_MS = 5000
  // 价格为每百万 token 的人民币单价，数组依次为空闲价和高峰价。工作日高峰按北京时间计算，历史账单按各时段的生效日期选价。费率来源见 https://api-docs.deepseek.com/zh-cn/quick_start/pricing
  const PEAK_HOURS = [
    [9, 12],
    [14, 18],
  ]
  // Flash（正式模型名 deepseek-flash = DeepSeek-V4.1-Flash）
  const BASE_PRICE = { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] }
  // Pro 为 Flash 的 3 倍价（官方 2026-08-17 生效）。官方 2026-09-14 公告：V4 Pro 继续提供 API 服务、
  // 计费方式保持不变——此前"9/14 12:00 起 pro 请求路由到 V4.1 Flash 并按 Flash 价计费"的安排已取消，
  // 因此这里不做按日期的降级切换。
  const PRO_PRICE = { hit: [0.15, 0.3], miss: [4.5, 9.0], out: [13.5, 27.0] }
  const PRICING = {
    'deepseek-flash': BASE_PRICE,
    'deepseek-v4-flash-vision-exp': BASE_PRICE, // 旧名已下线,请求由 V4.1-Flash 提供,按 Flash 价计费
    'deepseek-v4-flash': BASE_PRICE, // 同上
    'deepseek-v4-pro': PRO_PRICE,
    _default: BASE_PRICE,
  }
  // 用户自定义单价（自定义 API 模型面板里填的「元/百万 token」），按 matchIds 子串匹配，优先于内置价目表
  let CUSTOM_PRICES = {}
  // 自定义单价的币种/汇率（与 CUSTOM_PRICES 同键）：单价若按美元填写，记账时按用户填的汇率换算成人民币
  let CUSTOM_PRICE_META = {}
  function customPriceMetaFor(model) {
    const m = String(model || '').toLowerCase()
    // 按键长降序：最长命中优先，避免短关键字（如 pro）误伤别的模型
    for (const key of Object.keys(CUSTOM_PRICE_META).sort((a, b) => b.length - a.length)) {
      if (key && m.indexOf(key) !== -1) return CUSTOM_PRICE_META[key]
    }
    return null
  }
  function priceFor(model) {
    const m = String(model || '').toLowerCase()
    // 自定义单价同样按键长降序匹配（与 customPriceMetaFor 保持一致）
    for (const key of Object.keys(CUSTOM_PRICES).sort((a, b) => b.length - a.length)) {
      if (key && m.indexOf(key) !== -1) return CUSTOM_PRICES[key]
    }
    for (const key of Object.keys(PRICING)) {
      if (key === '_default') continue
      if (m.indexOf(key) !== -1) return PRICING[key]
    }
    return PRICING._default
  }
  // 按各时间桶的 Unix 秒数换算北京时间。周末全天谷价自 WEEKEND_VALLEY_FROM_SEC 起生效，更早的时间桶沿用当期规则。
  const WEEKEND_VALLEY_FROM_SEC = Math.floor(Date.UTC(2026, 7, 22, 16, 0, 0) / 1000)   // = 北京时间 2026-08-23 00:00
  // ===== 法定节假日全天谷价（官方 2026-09-19 说明）=====
  // 依据：《国务院办公厅关于 2026 年部分节假日安排的通知》（国办发明电〔2025〕7 号，2025-11-04）
  //       + DeepSeek API 官方计费脚注「周一至周五（不含中国法定节假日）…其余时段，包括周末及
  //       中国法定节假日全天均为空闲时段」。
  // 只需列**放假**的日期：调休上班日全部落在周末（2026 年为 1/4、2/14、2/28、5/9、9/20、10/10），
  // 按"周末也算谷价"的规则本来就是谷价，无需单列。
  // ⚠️ **每年 11 月国务院发布次年安排后，必须在这里补下一年的日期**（探针 `_peak-holiday-check.mjs`
  // 会检查当年是否已覆盖并给出提醒）。
  const HOLIDAY_VALLEY = {
    '2026-01-01': 1, '2026-01-02': 1, '2026-01-03': 1, // 元旦 1/1–1/3（1/4 周日上班）
    '2026-02-15': 1, '2026-02-16': 1, '2026-02-17': 1, '2026-02-18': 1, '2026-02-19': 1, // 春节 2/15–2/23（9 天）
    '2026-02-20': 1, '2026-02-21': 1, '2026-02-22': 1, '2026-02-23': 1,
    '2026-04-04': 1, '2026-04-05': 1, '2026-04-06': 1, // 清明 4/4–4/6
    '2026-05-01': 1, '2026-05-02': 1, '2026-05-03': 1, '2026-05-04': 1, '2026-05-05': 1, // 劳动节 5/1–5/5（5/9 周六上班）
    '2026-06-19': 1, '2026-06-20': 1, '2026-06-21': 1, // 端午 6/19–6/21
    '2026-09-25': 1, '2026-09-26': 1, '2026-09-27': 1, // 中秋 9/25–9/27
    '2026-10-01': 1, '2026-10-02': 1, '2026-10-03': 1, '2026-10-04': 1, // 国庆 10/1–10/7（9/20 周日、10/10 周六上班）
    '2026-10-05': 1, '2026-10-06': 1, '2026-10-07': 1,
  }
  // 这条规则自 2026-09-19 起生效（此前历史分桶按旧规则计价）。2026 年内落在 8/17（峰谷机制实施）
  // 与 9/19 之间没有任何"工作日的法定节假日"，所以对 2026 年的账目没有影响；次年（2027）之后
  // 整年的节假日都会走到这个分支。
  const HOLIDAY_VALLEY_FROM_SEC = Math.floor(Date.UTC(2026, 8, 18, 16, 0, 0) / 1000)   // = 北京时间 2026-09-19 00:00
  // 下发给前端（挂件）的节假日清单：前端「时段倒计时」也要按节假日算下一切换点，
  // 而前端无法自己知道法定安排，所以由宿主单一来源下发。每次 /dsh-whale/balance 都会带上。
  const HOLIDAY_VALLEY_LIST = Object.keys(HOLIDAY_VALLEY).sort()
  function isHolidayValley(bjDate) {
    try {
      return !!HOLIDAY_VALLEY[bjDate.toISOString().slice(0, 10)]
    } catch (err) { return false }
  }
  function isPeakTime(timeSec) {
    if (!isFinite(Number(timeSec))) return false
    const n = Number(timeSec)
    const bj = new Date(n * 1000 + 8 * 3600 * 1000)
    if (n >= WEEKEND_VALLEY_FROM_SEC) {
      const dow = bj.getUTCDay() // 0=周日 6=周六（bj 按 UTC 读即为北京日历日）
      if (dow === 0 || dow === 6) return false
    }
    // 法定节假日全天谷价（含调休放假的工作日）
    if (n >= HOLIDAY_VALLEY_FROM_SEC && isHolidayValley(bj)) return false
    const hour = bj.getUTCHours()
    for (const [start, end] of PEAK_HOURS) {
      if (hour >= start && hour < end) return true
    }
    return false
  }
  // 下一个峰谷切换时刻（epoch 秒）：与 isPeakTime 完全同源（含周末 + 法定节假日规则）。
  // 只需扫北京时间的小时边界 0/9/12/14/18 点；最长假期（春节 9 天）也只到第 9 天，
  // 这里扫 12 天留足余量。返回 null 表示 12 天内没有切换点（当前规则下不会发生），
  // 由前端回退到自己的本地推算。
  function nextPeakChangeAt(timeSec) {
    const n = Number(timeSec)
    if (!isFinite(n)) return null
    const cur = isPeakTime(n)
    const day0 = Math.floor((n + 8 * 3600) / 86400) * 86400 // 北京当日 00:00（在 +8h 平移坐标系里）
    for (let d = 0; d <= 12; d++) {
      for (const edge of [0, 9, 12, 14, 18]) {
        const cand = day0 + d * 86400 + edge * 3600 - 8 * 3600
        if (cand <= n + 1) continue
        if (isPeakTime(cand) !== cur) return cand
      }
    }
    return null
  }
    function registerLedgerRoute(route) {
      return registerRoute({...route,handler:(req,res)=>{
        if (!ledgerEnabled()) {
          res.writeHead(403,JSON_HEADERS)
          return res.end(JSON.stringify({error:'余额记账插件已关闭'}))
        }
        return ledgerRequests.run(ledgerController.signal,()=>route.handler(req,res))
      }})
    }
    const ledgerEnabled = () => activePlugin('ledger')
    const ledgerRequests=new AsyncLocalStorage()
    let ledgerController=new AbortController()
    let ledgerGeneration
    try { ledgerGeneration = generation(profile.read(), 'ledger') } catch { /* Diagnostics still opens with damaged storage. */ }
    let balanceCache = null
    let balanceInFlight = null
    // 每轮对话消耗统计：按 (session.id, turn) 分桶聚合，完成后写入 lastTurn。
    // 用 Map 分桶避免主会话与子代理（spawn/fork）并行时串账。
    let turnAggs = new Map() // sessionId -> { turn, cost, tokens, byModel, byModelTokens, lastTs }
    let lastTurn = null // { turn, amount, tokens, ts }
    let lastTurnSeq = 0

    // 持久化 seq：热重载/重启后 seq 继续递增，前端不会把新轮次误判为旧轮次
    function readTurnSeq() {
      for (const p of TURN_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          if (parsed && typeof parsed.seq === 'number' && parsed.seq >= 0) return parsed.seq
        } catch (err) {}
      }
      return 0
    }
    function writeTurnSeq(seq) {
      const body = JSON.stringify({ seq, updatedAt: new Date().toISOString() })
      for (const p of TURN_FILE_CANDIDATES) {
        try { fs.writeFileSync(p, body, 'utf8'); return } catch (err) {}
      }
    }
    lastTurnSeq = readTurnSeq()

    function finalizeTurn(sessionId) {
      const agg = turnAggs.get(sessionId)
      if (agg && agg.cost > 0) {
        // 子会话仍写入金额和用量事件，静音仅影响任务结束提示。
        const isSub = subagentSessions.has(String(sessionId || '')) && subagentMuteOn()
        lastTurn = { turn: agg.turn, amount: agg.cost, tokens: agg.tokens, ts: agg.lastTs }
        if (!isSub) {
          lastTurnSeq++
          writeTurnSeq(lastTurnSeq)
        }
        // 按模型拆分写入用量事件(模型明细的唯一来源)
        const byModel = agg.byModel || {}
        const byModelTokens = agg.byModelTokens || {}
        const modelNames = Object.keys(byModel)
        if (modelNames.length) {
          for (const mname of modelNames) {
            appendUsageEvent({ ts: agg.lastTs, model: mname, cost: byModel[mname], tokens: byModelTokens[mname] || 0 })
            // 自定义模型：按 matchIds 归属到注册表里的模型（余额差不可用时作为该模型的今日已用兜底）
            apiAttributeEvent(mname, byModel[mname], byModelTokens[mname] || 0)
          }
        } else {
          appendUsageEvent({ ts: agg.lastTs, model: '未知', cost: agg.cost, tokens: agg.tokens })
        }
      }
      turnAggs.delete(sessionId)
    }
    // 监听会话事件流：assistant/message 携带每步真实 usage，按 (session,turn) 聚合；
    // turn/end 时结算该会话本轮并写入 lastTurn
    function handleSessionEvent(sessionId, event) {
      try {
        const type = event && event.type
        const d = event && event.data
        if (!d || typeof d !== 'object') return
        if ((type==='turn/end' || type==='assistant/message') && !ledgerEnabled()) {turnAggs.delete(sessionId);return}
        if (type === 'turn/end') {
          finalizeTurn(sessionId)
          return
        }
        if (type !== 'assistant/message') return
        const turn = Number(d.turn)
        const usage = d.usage
        if (!usage || typeof usage !== 'object' || !isFinite(turn)) return
        let agg = turnAggs.get(sessionId)
        if (!agg || agg.turn !== turn) {
          if (agg) finalizeTurn(sessionId)
          agg = { turn, cost: 0, tokens: 0, byModel: {}, byModelTokens: {}, lastTs: Date.now() }
          turnAggs.set(sessionId, agg)
        }
        const input = Number(usage.inputTokens) || 0
        const cache = Number(usage.cacheReadTokens) || 0
        const output = Number(usage.outputTokens) || 0
        // reasoningTokens 已计入输出 token，汇总用量时避免重复计算。
        const outputBilled = output // DSH outputTokens already includes reasoningTokens.
        const toks = input + cache + outputBilled
        agg.tokens += toks
        // 定价换算（CNY/百万 token；缓存命中=输入价，其余按各自档位），并按模型拆分
        const model = d.message && d.message.source ? d.message.source.model : ''
        // 每轮结算前刷新一次自定义单价（10 秒节流），让自定义 API 模型用用户填的价格计费
        try { refreshCustomPrices() } catch (err) {}
        const p = priceFor(model)
        const off = isPeakTime(Math.floor(Date.now() / 1000)) ? 1 : 0
        let costMsg = (cache / 1e6) * p.hit[off] + (input / 1e6) * p.miss[off] + (outputBilled / 1e6) * p.out[off]
        // 自定义单价若按美元填写，按用户填的汇率换算成人民币（账本统一按 CNY 记账）
        try {
          const meta = customPriceMetaFor(model)
          if (meta && meta.cur === 'USD' && Number(meta.rate) > 0) costMsg = costMsg * Number(meta.rate)
        } catch (err) {}
        agg.cost = addMoney(agg.cost, costMsg)
        if (model) {
          agg.byModel[model] = addMoney(agg.byModel[model] || 0, costMsg)
          agg.byModelTokens[model] = (agg.byModelTokens[model] || 0) + toks
        }
        agg.lastTs = Date.now()
      } catch (err) {}
    }

    function pickBalanceInfo(infos) {
      if (!Array.isArray(infos) || infos.length === 0) return null
      const num = (x) => (x && x.total_balance !== undefined ? Number(x.total_balance) : NaN)
      return (
        infos.find((x) => x && x.currency === 'CNY' && num(x) > 0) ||
        infos.find((x) => num(x) > 0) ||
        infos.find((x) => x && x.currency === 'CNY') ||
        infos[0]
      )
    }

    let accountDiag = ''
    async function fetchAccountBalance() {
      ledgerRequests.getStore()?.throwIfAborted()
      let account = null
      accountDiag = ''
      try { account = typeof ctx.get === 'function' ? ctx.get('deepseekAccount') : null } catch (err) { account = null }
      if (!account || typeof account.getBalance !== 'function') { accountDiag = '当前 DSH 没有账号服务'; return null }
      // 账户标识：优先用账号服务给的稳定 id（不同账号 → 不同账本 scope）；取不到就退回固定标识。一律 sha256[:24] 十六进制 —— accounting.mjs 校验 scope 必须匹配 /^[a-zA-Z0-9_-]{1,80}$/。
      let accountId = null
      try {
        const state = typeof account.getState === 'function' ? account.getState() : null
        accountId = (state && (state.userId || (state.profile && state.profile.userId))) || null
      } catch (err) { accountId = null }
      let result
      try {
        result = await account.getBalance({
          version: String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || '') || 'unknown',
          locale: String(process.env.DSH_LOCALE || '') || 'zh_CN',
          timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60, // 东为正的整秒
        })
      } catch (err) {
        accountDiag = '账号余额接口调用失败: ' + String((err && err.message) || err).slice(0, 120)
        return null
      }
      if (!result) { accountDiag = '未登录 DeepSeek 账号（没有账号凭据）'; return null }
      if (result.status !== 'ready') { accountDiag = '账号余额接口未就绪（' + String(result.status || 'unknown') + '）'; return null }
      const accNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null }
      // 充值余额为零时，有效的赠金余额仍计入总额。
      const normRaw = Array.isArray(result.value) ? result.value : []
      const bonusRaw = Array.isArray(result.bonusWallets) ? result.bonusWallets : []
      const usable = (list) => list.filter((w) => w && accNum(w.balance) !== null)
      const normWallets = usable(normRaw)
      const bonusWallets = usable(bonusRaw)
      const allWallets = normWallets.concat(bonusWallets)
      if (allWallets.length === 0) {
        // 两边都没有可用钱包 = 真的没有数据（未激活/账号没有任何钱包），不是"余额 0"
        accountDiag = normRaw.length || bonusRaw.length ? '钱包字段不可用' : '账号没有余额钱包'
        return null
      }
      // 币种：优先「有余额的那个钱包」的币种（CNY 优先），其次任何 CNY 钱包，最后第一个
      const curOf = (w) => String((w && w.currency) || 'CNY').toUpperCase()
      const nonzero = allWallets.filter((w) => Number(w.balance) > 0)
      const curPick = nonzero.find((w) => curOf(w) === 'CNY') || nonzero[0]
        || allWallets.find((w) => curOf(w) === 'CNY') || allWallets[0]
      const currency = curOf(curPick)
      const sumOf = (list) => list
        .filter((w) => w && curOf(w) === currency && accNum(w.balance) !== null)
        .reduce((s, w) => s + Number(w.balance), 0)
      const recharge = sumOf(normWallets)
      const bonus = sumOf(bonusWallets)
      accountDiag = ''
      return {
        ok: true,
        // 充值 + 赠金：与 API key 路径的 `total_balance` 同口径（那个字段本身也是两者相加），否则"按余额差"推算的今日已用会偏小。
        totalBalance: Number((recharge + bonus).toFixed(6)),
        // 两个分量单独下发，供「赠金 / 账户余额」两个自定义模块使用
        rechargeBalance: Number(recharge.toFixed(6)),
        bonusBalance: Number(bonus.toFixed(6)),
        currency,
        balanceSource: 'account',
        accountTag: createHash('sha256').update('dsh-account:' + (accountId === null ? 'default' : String(accountId))).digest('hex').slice(0, 24),
        updatedAt: new Date().toISOString(),
      }
    }

    async function accountFallback(keyErr) {
      let acc = null
      try {
        acc = await Promise.race([
          fetchAccountBalance(),
          new Promise((r) => setTimeout(() => { accountDiag = '账号余额请求超时'; r(null) }, ACCOUNT_FALLBACK_MS)),
        ])
      } catch (err) {
        acc = null
        accountDiag = accountDiag || ('账号余额异常: ' + String((err && err.message) || err).slice(0, 120))
      }
      if (acc) return acc
      const keyPart = keyErr
        ? ('API key 路：' + String((keyErr.error || keyErr.code || '失败')).slice(0, 160))
        : '未配置 DEEPSEEK_API_KEY'
      return {
        ok: false,
        code: keyErr ? 'BOTH_FAILED' : 'NO_KEY',
        error: keyPart + '；账号登录路：' + (accountDiag || '拿不到余额'),
      }
    }
    async function fetchBalance() {
      // 宿主凭据服务可能晚于挂件启动，余额查询允许稍后重试。
      let cred = null
      let credErr = null
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          cred = await ctx.credentials.resolve('DEEPSEEK_API_KEY')
          credErr = null
          break
        } catch (err) {
          credErr = err
          if (attempt === 0) { await new Promise((r) => setTimeout(r, 700)); continue }
          return await accountFallback({ code: 'NO_KEY', error: '凭据读取失败: ' + String((err && err.message) || err).slice(0, 160) })
        }
      }
      if (!cred) {
        // 没有 API key 时退回 DSH 账号登录态；两条路互不干扰，API key 始终第一优先。
        return await accountFallback(null)
      }
      const apiFail = await fetchApiKeyBalance(cred)
      if (apiFail.ok) return apiFail
      // key 路任何失败都再试一次账号路（401/结构异常/超时都算）
      void credErr
      return await accountFallback(apiFail)
    }

    // API key 路
    async function fetchApiKeyBalance(cred) {
      let lastErr = null
      for (let attempt = 0; attempt < 2; attempt++) {
        ledgerRequests.getStore()?.throwIfAborted()
        let res
        try {
          res = await fetch(BALANCE_URL, {
            headers: { Authorization: 'Bearer ' + cred.value },
            signal: AbortSignal.any([ledgerRequests.getStore() ?? ledgerController.signal,AbortSignal.timeout(8000)]),
          })
        } catch (err) {
          lastErr = err
          if (attempt === 0) await new Promise((r) => setTimeout(r, 500))
          continue
        }
        if (!res.ok) {
          lastErr = new Error('HTTP ' + res.status)
          if (res.status < 500) break
          if (attempt === 0) await new Promise((r) => setTimeout(r, 500))
          continue
        }
        let data
        try {
          data = await res.json()
        } catch (err) {
          return { ok: false, code: 'PARSE', error: '余额接口返回不是合法 JSON' }
        }
        const info = pickBalanceInfo(data && data.balance_infos)
        if (!info || info.total_balance === undefined || !Number.isFinite(Number(info.total_balance))) {
          return { ok: false, code: 'SHAPE', error: '余额接口返回结构异常' }
        }
        const numOr = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null }
        return {
          ok: true,
          totalBalance: Number(info.total_balance),
          // 官方 /user/balance 除 total_balance 外还给了 granted_balance（未过期赠金）与topped_up_balance（充值）。取不到就是 null（界面显示 —，不臆造 0 —— 0 会被记账当成"余额真的见底"，那是另一种语义）。两个分量供自定义模块里的「赠金 / 账户余额」使用。
          bonusBalance: numOr(info.granted_balance),
          rechargeBalance: numOr(info.topped_up_balance),
          accountTag: createHash('sha256').update(String(cred.value)).digest('hex').slice(0, 24),
          currency: String(info.currency || 'CNY'),
          balanceSource: 'apikey',
          updatedAt: new Date().toISOString(),
        }
      }
      const transient = !(lastErr && /^HTTP 4\d\d/.test(lastErr.message))
      return {
        ok: false,
        code: 'HTTP',
        transient: transient,
        error: '余额接口请求失败: ' + String((lastErr && lastErr.message) || lastErr).slice(0, 200),
      }
    }

    function todayKey() { return beijingDay() }
    // 主账本最多保留 90 天或两万条事件，日汇总保留 365 天，超过期限的数据移入归档。
    function usageArchivePath() {
      for (const p of USAGE_FILE_CANDIDATES) {
        try {
          fs.accessSync(path.dirname(p), fs.constants.W_OK)
          return path.join(path.dirname(p), '.dshw-usage-archive.json')
        } catch (err) {}
      }
      return path.join(DSH_HOME, '.dshw-usage-archive.json')
    }
    function readUsageArchive() {
      try {
        const j = JSON.parse(fs.readFileSync(usageArchivePath(), 'utf8'))
        if (j && typeof j === 'object') return j
      } catch (err) {}
      return { version: 1, events: [], history: {} }
    }
    // 返回 true 表示账本被裁剪过（调用方随后写盘即可）
    function pruneLedgerUsage(led) {
      try {
        const ev = Array.isArray(led.events) ? led.events : []
        const hist = (led.history && typeof led.history === 'object') ? led.history : {}
        const dateCut90 = dayAdd(todayKey(), -90)
        const dateCut365 = dayAdd(todayKey(), -365)
        const keepEv = []
        const dropEv = []
        for (const e of ev) {
          const day = String((e && e.day) || '')
          if (day && day < dateCut90) dropEv.push(e)
          else keepEv.push(e)
        }
        if (keepEv.length > 20000) {
          const extra = keepEv.length - 20000
          for (const e of keepEv.splice(0, extra)) dropEv.push(e)
        }
        const dropHist = {}
        let histDropped = 0
        for (const day of Object.keys(hist)) {
          if (String(day) < dateCut365) {
            dropHist[day] = hist[day]
            delete hist[day]
            histDropped++
          }
        }
        if (!dropEv.length && !histDropped) return false
        const ar = readUsageArchive()
        ar.events = Array.isArray(ar.events) ? ar.events : []
        for (const e of dropEv) ar.events.push(e)
        if (ar.events.length > 200000) ar.events.splice(0, ar.events.length - 200000)
        ar.history = Object.assign({}, ar.history || {}, dropHist)
        ar.updatedAt = new Date().toISOString()
        ar.note = '小鲸鱼记账归档：events 超 90 天或超 2 万条、history 超 365 天的部分'
        try { fs.writeFileSync(usageArchivePath(), JSON.stringify(ar), 'utf8') } catch (err) { return false }
        led.events = keepEv
        led.history = hist
        return true
      } catch (err) { return false }
    }
    function dayKeyOfDate(d) { return beijingDay(d.getTime()) }
    function dayKeyFromTs(ts) { return beijingDay(Number(ts)) }
    function dayAdd(baseDayStr, delta) { return dayOffset(baseDayStr, delta) }
    // 每轮结算后追加一条用量事件(模型明细/7天/全部记录的来源;上限 8000 条)
    function appendUsageEvent(ev) {
      const led = readUsageLedger()
      led.events = Array.isArray(led.events) ? led.events : []
      led.events.push({
        ts: Number(ev.ts) || Date.now(),
        day: dayKeyFromTs(Number(ev.ts) || Date.now()),
        model: String(ev.model || '未知'),
        cost: preciseMoney(Number(ev.cost) || 0),
        tokens: Math.round(Number(ev.tokens) || 0),
      })
      // 保留策略：events 90 天 / 最多 2 万条（超期或超量归档到 .dshw-usage-archive.json）
      pruneLedgerUsage(led)
      writeUsageLedger(led)
    }
    // 供面板/窗口使用的汇总:今日(按模型降序)、近7天、7天合计、全部记录
    function usageRecordsPayload() {
      const led = readUsageLedger()
      const events = Array.isArray(led.events) ? led.events : []
      const today = todayKey()
      function modelsFor(day) {
        const map = new Map()
        for (const e of events) {
          if (e.day !== day) continue
          const name = String(e.model || '未知')
          map.set(name, addMoney(map.get(name) || 0, Number(e.cost) || 0))
        }
        return Array.from(map, ([model, cost]) => ({ model, cost, source: 'events', currency: 'CNY' }))
          .sort((a, b) => b.cost - a.cost)
      }
      function forDay(date) {
        const summary = daySummary(led, date)
        const models = modelsFor(date)
        return {
          ...summary, date, total: summary.amount, models,
          modelTotal: sumMoney(models.map(m => m.cost)), modelCurrency: 'CNY',
        }
      }
      const todayData = forDay(today)
      const days7 = Array.from({ length: 7 }, (_, i) => forDay(dayAdd(today, -i)))
      const total7ByCurrency = {}
      for (const d of days7) total7ByCurrency[d.currency] = addMoney(total7ByCurrency[d.currency] || 0, d.total)
      const days = new Set([today, ...Object.keys(led.history || {}), ...accountingDays(led)])
      for (const e of events) if (/^\d{4}-\d{2}-\d{2}$/.test(e.day)) days.add(e.day)
      return {
        ok: true, version: BUILD_VERSION, versionLabel: VERSION_LABEL, today: todayData, days7,
        total7: total7ByCurrency[todayData.currency] || 0, total7Currency: todayData.currency, total7ByCurrency,
        all: {
          days: Array.from(days).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().map(forDay),
          events: events.slice().sort((a, b) => b.ts - a.ts).slice(0, 500),
        },
        settings: readUsageSettings(),
      }
    }
    // ===== Codex 本地会话统计（Codex 适配 · 第一期）=====
    // 数据源：$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl 与 archived_sessions/*.jsonl（明文 JSONL）
    //   每行：{ type, timestamp, ordinal, payload }
    //   逐轮用量：type=token_count 的 payload.info.last_token_usage / total_token_usage
    //   模型归属：type=turn_context 的 payload.model
    // 口径：优先用「累计量的差值」（total_token_usage 单调递增，天然免疫一次轮次多条 token_count 的重复），
    //       用量拆分按该事件的 last_token_usage 比例缩放；累计缺失时退回 last_token_usage。
    // 缓存：$DSH_HOME/.dshw-codex.json（只存各文件聚合与 size/mtime，不存任何凭据，也不写 ~/.codex）
    function codexHome() {
      const env = String(process.env.CODEX_HOME || '').trim()
      for (const c of [env, path.join(os.homedir(), '.codex')]) {
        try { if (c && fs.existsSync(c)) return c } catch (err) {}
      }
      return ''
    }
    function readCodexCache() {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(DSH_HOME, '.dshw-codex.json'), 'utf8'))
        if (j && j.files && typeof j.files === 'object') return j
      } catch (err) {}
      return { version: 1, files: {} }
    }
    function writeCodexCache(c) {
      try { fs.writeFileSync(path.join(DSH_HOME, '.dshw-codex.json'), JSON.stringify(c), 'utf8'); return true } catch (err) { return false }
    }
    function listCodexSessionFiles(root) {
      const out = []
      const walk = (dir, depth) => {
        if (depth > 6) return
        let ents = []
        try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch (err) { return }
        for (const e of ents) {
          const p = path.join(dir, e.name)
          if (e.isDirectory()) walk(p, depth + 1)
          else if (/^rollout-.*\.jsonl$/i.test(e.name)) out.push(p)
        }
      }
      walk(path.join(root, 'sessions'), 0)
      walk(path.join(root, 'archived_sessions'), 0)
      return out
    }
    // 解析单个会话文件的文本 → { days, rl, rlTs }读取改由调用方异步完成（先判大小、读完让出事件循环），这里只做纯解析。
    function parseCodexFileText(text) {
      const days = {}
      let model = 'codex'
      let prevTotal = null
      let lastRl = null, rlTs = 0
      if (typeof text !== 'string' || !text) return { days, rl: null, rlTs: 0 }
      const bump = (day, mk, v) => {
        days[day] = days[day] || {}
        const cur = days[day][mk] || { in: 0, cached: 0, cwrite: 0, out: 0, reason: 0, total: 0, turns: 0 }
        cur.in += v.in; cur.cached += v.cached; cur.cwrite += v.cwrite
        cur.out += v.out; cur.reason += v.reason; cur.total += v.total; cur.turns += v.turns
        days[day][mk] = cur
      }
      for (const line of text.split('\n')) {
        if (!line || line.charCodeAt(0) !== 123) continue // 只处理 '{' 开头的行
        let o = null
        try { o = JSON.parse(line) } catch (err) { continue }
        const p = o && o.payload
        if (!p) continue
        if (o.type === 'turn_context') {
          if (p.model) model = String(p.model)
          continue
        }
        if (o.type !== 'event_msg' || p.type !== 'token_count') continue
        const info = p.info
        if (!info || typeof info !== 'object') continue
        const last = info.last_token_usage || null
        const tot = info.total_token_usage || null
        const ts = Date.parse(String(o.timestamp || '')) || 0
        if (!ts) continue
        const day = dayKeyFromTs(ts)
        // 该次增量
        let delta = null
        const totAll = tot ? Number(tot.total_tokens) || 0 : 0
        if (totAll > 0) {
          if (prevTotal === null || totAll < prevTotal) delta = totAll
          else delta = totAll - prevTotal
          prevTotal = totAll
        }
        if (delta === null || delta <= 0) {
          if (!last) continue
          delta = Number(last.total_tokens) || 0
        }
        if (delta <= 0) continue
        // 拆分：按 last_token_usage 的比例缩放到 delta
        const lTotal = last ? Number(last.total_tokens) || 0 : 0
        const k = (lTotal > 0 && last) ? delta / lTotal : 0
        const v = last && k > 0
          ? {
            in: Math.round((Number(last.input_tokens) || 0) * k),
            cached: Math.round((Number(last.cached_input_tokens) || 0) * k),
            cwrite: Math.round((Number(last.cache_write_input_tokens) || 0) * k),
            out: Math.round((Number(last.output_tokens) || 0) * k),
            reason: Math.round((Number(last.reasoning_output_tokens) || 0) * k),
          }
          : { in: 0, cached: 0, cwrite: 0, out: 0, reason: 0 }
        bump(day, model, { in: v.in, cached: v.cached, cwrite: v.cwrite, out: v.out, reason: v.reason, total: delta, turns: 1 })
        // 订阅窗口快照：Codex 在 token_count 事件里带 rate_limits（ChatGPT 订阅 provider 才有值，
        // DeepSeek 这类 API-key provider 是 null）。保留最新的非空快照，供第二期展示。
        const rl = p.rate_limits
        if (rl && typeof rl === 'object' && (rl.primary || rl.secondary || rl.plan_type || rl.credits)) {
          if (ts >= rlTs) { lastRl = rl; rlTs = ts }
        }
      }
      return { days, rl: lastRl, rlTs }
    }
    // rate_limits 字段名在不同 Codex 版本里不一致 → 多候选键容错，换算成「已用% + 重置时间戳」
    function normalizeCodexWindow(w) {
      if (!w || typeof w !== 'object') return null
      const pick = (keys) => {
        for (const k of keys) {
          const raw = w[k]
          if (raw === null || raw === undefined || raw === '') continue
          const n = Number(raw)
          if (isFinite(n)) return n
        }
        return null
      }
      let usedPct = pick(['used_percent', 'usedPercent', 'percent', 'used_pct', 'usage_percent', 'usagePercent'])
      const remainPct = pick(['remaining_percent', 'remainingPercent', 'left_percent', 'remaining_pct'])
      if (usedPct === null && remainPct !== null) usedPct = Math.max(0, 100 - remainPct)
      let resetAt = null
      const secs = pick(['resets_in_seconds', 'resetsInSeconds', 'reset_after_seconds', 'reset_in_seconds', 'seconds_until_reset'])
      if (secs !== null && secs >= 0) resetAt = Date.now() + secs * 1000
      else {
        const abs = w.resets_at || w.reset_at || w.reset_time || w.next_reset || w.resetAt || w.nextResetTime
        if (typeof abs === 'number' && isFinite(abs)) resetAt = abs < 1e12 ? abs * 1000 : abs
        else if (typeof abs === 'string' && abs) { const t = Date.parse(abs); if (isFinite(t)) resetAt = t }
      }
      const windowMinutes = pick(['window_minutes', 'windowMinutes', 'window', 'period_minutes'])
      const label = String(w.limit_name || w.name || w.label || w.window_name || '')
      if (usedPct === null && resetAt === null) return null
      return { usedPct, resetAt, windowMinutes, label }
    }
    function normalizeCodexRateLimits(rl) {
      if (!rl || typeof rl !== 'object') return null
      const primary = normalizeCodexWindow(rl.primary)
      const secondary = normalizeCodexWindow(rl.secondary)
      if (!primary && !secondary) return null
      return {
        primary, secondary,
        planType: rl.plan_type ? String(rl.plan_type) : '',
        limitName: rl.limit_name ? String(rl.limit_name) : (rl.limit_id ? String(rl.limit_id) : ''),
        reached: rl.rate_limit_reached_type ? String(rl.rate_limit_reached_type) : '',
      }
    }
    // 按文件增量更新扫描缓存。
    const CODEX_MAX_FILE_BYTES = 32 * 1024 * 1024
    const CODEX_BUDGET_FILES = 400
    const CODEX_BUDGET_BYTES = 96 * 1024 * 1024
    const CODEX_SNAP_TTL = 60 * 1000
    const yieldLoop = () => new Promise((r) => setImmediate(r))

    // 汇总（带增量缓存：只有变化的文件才重新解析）。异步、受预算约束。
    async function codexScan() {
      const home = codexHome()
      if (!home) return { ok: false, error: '未找到 Codex 目录（$CODEX_HOME 或 ~/.codex）' }
      const cache = readCodexCache()
      const files = listCodexSessionFiles(home)
      const keep = {}
      let changed = 0, skipped = 0, skippedBytes = 0, deferred = 0, readBytes = 0, parsedCount = 0
      for (const f of files) {
        let st = null
        try { st = await fs.promises.stat(f) } catch (err) { continue }
        const prev = cache.files[f]
        if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs && prev.days) {
          keep[f] = prev
          if (prev.skip === 'too-big') { skipped++; skippedBytes += Number(st.size) || 0 }
          continue
        }
        // ① 单文件上限：跳过超大文件（errno 不再产生，也不再每轮重读）
        if (st.size > CODEX_MAX_FILE_BYTES) {
          keep[f] = { size: st.size, mtimeMs: st.mtimeMs, days: {}, rl: null, rlTs: 0, skip: 'too-big' }
          skipped++; skippedBytes += st.size; changed++
          continue
        }
        // ② 单轮预算：本轮读够了就停，剩下的留到下一次刷新
        if (readBytes + st.size > CODEX_BUDGET_BYTES || parsedCount >= CODEX_BUDGET_FILES) { deferred++; continue }
        let text = ''
        try { text = await fs.promises.readFile(f, 'utf8') } catch (err) { text = '' }
        readBytes += st.size
        const parsed = parseCodexFileText(text)
        keep[f] = { size: st.size, mtimeMs: st.mtimeMs, days: parsed.days, rl: parsed.rl || null, rlTs: parsed.rlTs || 0 }
        changed++
        parsedCount++
        await yieldLoop() // ③ 每个文件让出一次，HTTP 请求不会被整轮扫描堵住
      }
      if (changed > 0 || Object.keys(cache.files).length !== Object.keys(keep).length) {
        writeCodexCache({ version: 1, files: keep, builtAt: Date.now() })
      }
      const today = dayKeyFromTs(Date.now())
      const month = today.slice(0, 7)
      const byDay = {}
      const byModel = {}
      let totalTokens = 0, todayTokens = 0, monthTokens = 0, outTokens = 0, reasonTokens = 0, cachedTokens = 0
      let bestRl = null, bestRlTs = -1
      for (const f of Object.keys(keep)) {
        if (keep[f].rl && (keep[f].rlTs || 0) >= bestRlTs) { bestRl = keep[f].rl; bestRlTs = keep[f].rlTs || 0 }
        const days = keep[f].days || {}
        for (const d of Object.keys(days)) {
          const day0 = byDay[d] || (byDay[d] = { tokens: 0, turns: 0, models: {} })
          for (const m of Object.keys(days[d])) {
            const v = days[d][m] || {}
            day0.tokens += Number(v.total) || 0
            day0.turns += Number(v.turns) || 0
            day0.models[m] = (day0.models[m] || 0) + (Number(v.total) || 0)
            const bm = byModel[m] || (byModel[m] = { tokens: 0, out: 0, reason: 0, cached: 0, turns: 0 })
            bm.tokens += Number(v.total) || 0
            bm.out += Number(v.out) || 0
            bm.reason += Number(v.reason) || 0
            bm.cached += Number(v.cached) || 0
            bm.turns += Number(v.turns) || 0
            totalTokens += Number(v.total) || 0
            outTokens += Number(v.out) || 0
            reasonTokens += Number(v.reason) || 0
            cachedTokens += Number(v.cached) || 0
            if (d === today) todayTokens += Number(v.total) || 0
            if (d.slice(0, 7) === month) monthTokens += Number(v.total) || 0
          }
        }
      }
      const days7 = []
      for (let i = 0; i < 7; i++) {
        const d = dayAdd(today, -i)
        days7.push({ date: d, tokens: (byDay[d] && byDay[d].tokens) || 0, turns: (byDay[d] && byDay[d].turns) || 0 })
      }
      return {
        ok: true, home, sessions: files.length, changed,
        // 把护栏的实际情况报出来，界面/日志能看出"有文件被跳过或本轮没扫完"
        skipped, skippedBytes, deferred, readBytes,
        maxFileBytes: CODEX_MAX_FILE_BYTES,
        todayTokens, monthTokens, totalTokens,
        outTokens, reasonTokens, cachedTokens,
        days7, byModel,
        // 第二期：订阅窗口（5h / 周）。仅当日志里带着带值的 rate_limits（ChatGPT 订阅 provider）时才有内容
        rateLimits: bestRl,
        windows: normalizeCodexRateLimits(bestRl),
        rateLimitsTs: bestRlTs > 0 ? bestRlTs : 0,
      }
    }
    let codexSnap = null
    let codexSnapAt = 0
    let codexScanP = null
    let codexCatchupT = null
    // 配置变更（例如用户在设置里关掉 Codex 统计）后必须让快照失效，
    // 否则下一次请求还会命中关闭前的旧快照、开关看起来"没生效"。
    function codexInvalidate() {
      codexSnap = null; codexSnapAt = 0; codexStatsOnV = null; codexStatsOnAt = 0
      // 根据设置和注册表重设 Codex 预热定时器。初始化期间相关状态可能尚未就绪。
      try { codexRearmPrewarm(true) } catch (err) {}
    }
    // 开关读取加 2 秒缓存：codexBackgroundRefresh 可能被高频调用（快照过期时每次 payload
    // 构建都会试一次），而 readSizeConfig() 是同步文件读 —— 不能放在热路径上。
    // 用户改设置时 codexInvalidate() 会清掉缓存，所以开关仍然是"立刻生效"。
    let codexStatsOnV = null, codexStatsOnAt = 0
    // 没有配置 Codex 模型时跳过本机会话扫描。
    function hasCodexModel() {
      try {
        for (const m of readApiRegistry().models) {
          const tpl = apiTemplateOf(m && m.provider)
          if (tpl && tpl.kind === 'codex') return true
        }
      } catch (err) {}
      return false
    }
    function codexStatsEnabledFresh() {
      if (!ledgerEnabled()) return false
      try {
        if (!hasCodexModel()) return false // 没有 Codex 模型 → 默认关闭（不是"用户关掉的"，见下面的提示文案）
        const cfg = readSizeConfig()
        return !cfg || cfg.codexStatsOn !== false
      } catch (err) { return false }
    }
    function codexStatsOn() {
      const now = Date.now()
      if (codexStatsOnV !== null && now - codexStatsOnAt < 2000) return codexStatsOnV
      const v = codexStatsEnabledFresh()
      codexStatsOnV = v
      codexStatsOnAt = now
      return v
    }
    // 关闭原因的文案：区分「用户自己关的」与「压根没配 Codex 模型（默认关）」
    function codexDisabledReason() {
      try { return hasCodexModel() ? 'Codex 统计已在设置里关闭' : '未添加 Codex 模型，本机统计默认关闭' } catch (err) { return 'Codex 统计已关闭' }
    }
    function codexBackgroundRefresh(delayMs) {
      if (codexScanP) return codexScanP // 已在扫：先返回，避免重复读配置/重复排队
      if (!codexStatsOn()) {
        codexSnap = { ok: false, disabled: true, error: codexDisabledReason() }
        codexSnapAt = Date.now()
        return null
      }
      if (delayMs > 0) {
        if (codexCatchupT) return null
        codexCatchupT = setTimeout(() => { codexCatchupT = null; codexBackgroundRefresh(0) }, delayMs)
        try { if (codexCatchupT.unref) codexCatchupT.unref() } catch (err) {}
        return null
      }
      codexScanP = codexScan()
        .then((s) => {
          codexSnap = s
          codexSnapAt = Date.now()
          // 本轮没扫完（预算用尽）→ 稍后补扫，逐步把统计补齐，而不是一次占满事件循环
          if (s && s.ok && s.deferred > 0) codexBackgroundRefresh(5000)
        })
        .catch((err) => {
          codexSnap = { ok: false, error: String((err && err.message) || err) }
          codexSnapAt = Date.now()
        })
        .finally(() => { codexScanP = null })
      return codexScanP
    }
    function codexSummaryCached() {
      const now = Date.now()
      if (!codexSnap || now - codexSnapAt > CODEX_SNAP_TTL) codexBackgroundRefresh(0)
      return codexSnap
    }
    async function codexSummaryEnsured(maxWaitMs) {
      const stale = !codexSnap || Date.now() - codexSnapAt > CODEX_SNAP_TTL
      const p = codexScanP || (stale ? codexBackgroundRefresh(0) : null)
      if (!p) return codexSnap
      try { await Promise.race([p, new Promise((r) => setTimeout(r, Math.max(200, maxWaitMs || 2500)))]) } catch (err) {}
      return codexSnap
    }
    // 仅在已配置 Codex 且启用统计时开启预热定时器。
    let codexPrewarmT = null, codexPrewarmI = null
    function codexPrewarmArmed() { return codexPrewarmT !== null || codexPrewarmI !== null }
    function codexDisarmPrewarm() {
      try { if (codexPrewarmT !== null) { clearTimeout(codexPrewarmT); codexPrewarmT = null } } catch (err) {}
      try { if (codexPrewarmI !== null) { clearInterval(codexPrewarmI); codexPrewarmI = null } } catch (err) {}
      try { if (codexCatchupT !== null) { clearTimeout(codexCatchupT); codexCatchupT = null } } catch (err) {}
    }
    function codexRearmPrewarm(immediate) {
      // 这里用不带 memo 的 fresh 判断：装载/改设置都要立刻生效，也不能把结果写进 `codexStatsOnV` 那份 2 秒记忆。
      const on = codexStatsEnabledFresh()
      if (!on) { codexDisarmPrewarm(); return false }
      // 已经挂着就什么都不做（避免每次保存模型都触发一次扫描；5 分钟轮询 + 按需 codexSummaryEnsured 已够）
      if (codexPrewarmArmed()) return true
      try {
        codexPrewarmT = setTimeout(function () { codexPrewarmT = null; try { codexBackgroundRefresh(0) } catch (err) {} }, immediate ? 0 : 1500)
        codexPrewarmI = setInterval(function () { try { codexBackgroundRefresh(0) } catch (err) {} }, 5 * 60 * 1000)
        // 释放插件时清理定时器。
        try { if (codexPrewarmT && codexPrewarmT.unref) codexPrewarmT.unref() } catch (err) {}
        try { if (codexPrewarmI && codexPrewarmI.unref) codexPrewarmI.unref() } catch (err) {}
      } catch (err) {}
      return true
    }
    try {
      // 启动时按需装载：没配 Codex ⇒ 一个定时器都不建（这就是"完全禁用"）
      codexRearmPrewarm(false)
      disposers.push(function () { codexDisarmPrewarm() })
    } catch (err) {}
    // 自定义 API 模型注册表=====文件：$DSH_HOME/.dshw-api.json → { version, models:[…], usage:{ [id]:{day,dayStart,lastBalance,delta,eventCost} } }密钥不落此文件：写入 DSH 官方凭据（ctx.credentials.set），读取走 credentials.resolve(keyRef)。
    function defaultApiRegistry() { return { version: 1, models: [], usage: {} } }
    function readApiRegistry() {
      for (const p of API_FILE_CANDIDATES) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8'))
          if (parsed && Array.isArray(parsed.models)) {
            if (!parsed.usage || typeof parsed.usage !== 'object') parsed.usage = {}
            return parsed
          }
        } catch (err) {}
      }
      return defaultApiRegistry()
    }
    function writeApiRegistry(reg) {
      const body = JSON.stringify(reg, null, 2)
      let ok = false
      for (const p of API_FILE_CANDIDATES) {
        try { fs.writeFileSync(p, body, 'utf8'); ok = true; break } catch (err) {}
      }
      // 注册表变了 ⇒ 重新评估要不要挂 Codex 预热。加了 Codex 模型 → 立刻挂上（并马上预热一次）；删掉了 / 用户关了开关 → 摘掉定时器（连定时器都不留）。
      try { if (ok) codexRearmPrewarm(true) } catch (err) {}
      return ok
    }
    function apiTemplateOf(provider) {
      return API_TEMPLATES[String(provider || '')] || null
    }
    // 内置 DeepSeek 永远存在（不进注册表文件），其余来自注册表
    function apiBuiltinModel() {
      const t = API_TEMPLATES.deepseek
      return { id: API_BUILTIN_ID, name: t.name, provider: 'deepseek', currency: t.currency, keyRef: t.keyRef, builtin: true, matchIds: ['deepseek'] }
    }
    function apiAllModels() {
      const custom = readApiRegistry().models.filter((m) => m && m.id && m.id !== API_BUILTIN_ID)
      return [apiBuiltinModel()].concat(custom)
    }
    function apiModelById(id) {
      if (String(id || '') === API_BUILTIN_ID) return apiBuiltinModel()
      return readApiRegistry().models.find((m) => m && m.id === id) || null
    }
    // JSON 取值：支持 a.b[0].c
    function pickJsonPath(obj, pathStr) {
      try {
        const parts = String(pathStr || '').replace(/\[(\d+)\]/g, '.$1').split('.').filter((x) => x.length > 0)
        let cur = obj
        for (const p of parts) {
          if (cur === null || cur === undefined) return undefined
          cur = cur[p]
        }
        return cur
      } catch (err) { return undefined }
    }
    function apiNum(v, scale) {
      const n = Number(v)
      if (!isFinite(n)) return null
      const s = isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1
      return n * s
    }
    // 模型设置中的空值沿用模板默认值。
    function mergeNonEmpty(base, over) {
      const out = Object.assign({}, base || {})
      const o = over && typeof over === 'object' ? over : {}
      for (const k of Object.keys(o)) {
        const v = o[k]
        if (v === undefined || v === null || v === '') continue
        if (v && typeof v === 'object' && !Array.isArray(v)) { out[k] = mergeNonEmpty(out[k], v); continue }
        out[k] = v
      }
      return out
    }
    // 递归去空：写注册表时用。让"没填的字段"根本不存在 → 模板默认值继续生效（配合 mergeNonEmpty）
    function stripEmptyDeep(o) {
      if (Array.isArray(o)) return o
      if (!o || typeof o !== 'object') return o
      const out = {}
      for (const k of Object.keys(o)) {
        const v = stripEmptyDeep(o[k])
        if (v === undefined || v === null || v === '') continue
        if (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length) continue
        out[k] = v
      }
      return out
    }
    // 仅接受 HTTP 和 HTTPS，排除元数据服务与链路本地地址。
    function assertSafeApiUrl(u) {
      let parsed
      try { parsed = new URL(u) } catch { throw new Error('无效的接口地址') }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('不支持的协议: ' + parsed.protocol)
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
      if (host === 'metadata.google.internal' || host === 'metadata.goog' || host === '100.100.100.200') throw new Error('禁止访问云元数据地址')
      const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
      if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])]
        if (a === 169 && b === 254) throw new Error('禁止访问 link-local 地址')
        if (a === 0) throw new Error('禁止访问该地址')
      }
      if (/^fe[89ab][0-9a-f]:/i.test(host)) throw new Error('禁止访问 link-local 地址')
      // 拒绝带 userinfo 的 URL，避免凭据进入日志或错误信息。
      if (parsed.username || parsed.password) throw new Error('接口地址不允许携带用户名/密码')
    }
    // 凭据仅发送至内置的厂商端点或本机已确认的自定义端点。
    function originOfUrl(u) {
      try {
        const p = new URL(String(u))
        if (p.protocol !== 'http:' && p.protocol !== 'https:') return ''
        return p.origin.toLowerCase()
      } catch (err) { return '' }
    }
    function templateOrigins(tpl) {
      const out = new Set()
      const add = (u) => {
        const s = String(u == null ? '' : u)
        if (!s || s.indexOf('{base}') >= 0) return
        const o = originOfUrl(s.replace('{key}', 'placeholder'))
        if (o) out.add(o)
      }
      add(tpl && tpl.probeUrl)
      add(tpl && tpl.balance && tpl.balance.url)
      add(tpl && tpl.balance && tpl.balance.usage && tpl.balance.usage.url)
      add(tpl && tpl.quota && tpl.quota.url)
      return out
    }
    function credentialMayGoTo(model, tpl, url) {
      const o = originOfUrl(url)
      if (!o) return false
      if (templateOrigins(tpl).has(o)) return true
      return !!(model && model.allowCustomHost === true)
    }
    function warnCredDestinationOnce(url) {
      try {
        const o = originOfUrl(url) || '(无效地址)'
        if (!warnCredDestinationOnce.seen) warnCredDestinationOnce.seen = new Set()
        if (warnCredDestinationOnce.seen.has(o)) return
        warnCredDestinationOnce.seen.add(o)
        console.warn('[whale-balance] 已拒绝把凭据发送到非内置端点：' + o
          + '（若这是你自建/自托管的网关，请在**本机**打开插件面板，对该模型勾选「允许把凭据发送到自定义地址」）')
      } catch (err) {}
    }
    // 解析凭据 + 目的地校验：所有"带凭据发请求"的地方都必须走这里
    async function keyForDestination(model, tpl, url) {
      let key = ''
      try {
        const cred = await ctx.credentials.resolve(model.keyRef || tpl.keyRef || '')
        key = cred && cred.value ? String(cred.value) : ''
      } catch (err) { key = '' }
      if (!key) return { key: '', code: 'NO_KEY', error: '未配置 ' + (model.keyRef || tpl.keyRef || 'API key') }
      if (!credentialMayGoTo(model, tpl, url)) {
        warnCredDestinationOnce(url)
        return {
          key: '', code: 'DEST_NOT_ALLOWED',
          error: '该地址不是 ' + String((tpl && tpl.name) || model.provider || '该厂商') + ' 的内置端点，'
            + '已拒绝把凭据发出去。若这是你自建/自托管的网关，请**在本机**打开插件面板，'
            + '对该模型勾选「允许把凭据发送到自定义地址」后重试。',
        }
      }
      return { key, code: '', error: '' }
    }
    function bodyWithPlaceholders(body, key, base, params) {
      let s = String(body == null ? '' : body)
      s = s.split('{key}').join(String(key == null ? '' : key))
      s = s.split('{base}').join(String(base == null ? '' : base))
      if (params && typeof params === 'object') {
        for (const k of Object.keys(params)) {
          const v = params[k]
          if (v === undefined || v === null || typeof v === 'object') continue
          s = s.split('{' + k + '}').join(String(v))
        }
      }
      return s
    }
    function httpMethodOf(cfg) {
      const m = String((cfg && cfg.method) || 'GET').trim().toUpperCase()
      return /^[A-Z]{3,7}$/.test(m) ? m : 'GET'
    }
    // 多个请求头用英文分号分隔，逐项校验名称和值。
    const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
    const HEADER_DENY = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'te', 'upgrade',
      'cookie', 'proxy-authorization', 'proxy-connection', 'keep-alive'])
    const HEADER_MAX_COUNT = 10
    const HEADER_NAME_MAX = 64
    const HEADER_VALUE_MAX = 1000
    const HEADER_RAW_MAX = 2000
    const headerWarned = new Set()
    function headerWarnOnce(name) {
      const k = String(name)
      if (headerWarned.has(k)) return
      headerWarned.add(k)
      try { console.warn('[dsh-whale] 已忽略请求头「' + k + '」（安全策略：非法头名或禁止的头）') } catch (err) {}
    }
    function headersFromAuth(auth, key) {
      const out = {}
      let raw = String(auth == null ? 'Bearer {key}' : auth)
      if (raw.length > HEADER_RAW_MAX) raw = raw.slice(0, HEADER_RAW_MAX)
      let count = 0
      for (const seg of raw.split(';')) {
        const s = seg.trim()
        if (!s) continue
        const i = s.indexOf(':')
        if (i === 0) continue // 「:xxx」没有头名 → 跳过
        const name = (i > 0 ? s.slice(0, i) : 'Authorization').trim()
        let value = (i > 0 ? s.slice(i + 1) : s).trim()
        if (!name || !value) continue
        if (name.length > HEADER_NAME_MAX || !HEADER_NAME_RE.test(name)) { headerWarnOnce(name); continue }
        if (HEADER_DENY.has(name.toLowerCase())) { headerWarnOnce(name); continue }
        if (!Object.prototype.hasOwnProperty.call(out, name) && count >= HEADER_MAX_COUNT) continue
        value = value.replace(/[\r\n]+/g, ' ').slice(0, HEADER_VALUE_MAX).replace('{key}', String(key == null ? '' : key))
        out[name] = value
        count++
      }
      return out
    }
    function headerNameExists(headers, lowerName) {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === lowerName) return true
      return false
    }
    async function apiFetchJson(url, auth, key, opts) {
      const o = opts || {}
      // 头列表（默认值仍是单个 Authorization，与老行为逐字节一致）
      const headers = headersFromAuth(auth, key)
      // URL 里也支持 {key}（如 Gemini 的 ?key=… 形式；auth 传空串时不带 Authorization 头）
      const u = String(url).replace('{key}', key)
      assertSafeApiUrl(u)
      const init = { headers, signal: AbortSignal.any([ledgerRequests.getStore() ?? ledgerController.signal,AbortSignal.timeout(15000)]) }
      const method = httpMethodOf(o)
      if (method !== 'GET') {
        init.method = method
        const raw = o.body
        if (raw !== undefined && raw !== null && String(raw).length) {
          // 用户自己在头列表里写了 Content-Type 就用他的（不覆盖）
          if (!headerNameExists(headers, 'content-type')) headers['Content-Type'] = 'application/json'
          init.body = bodyWithPlaceholders(raw, key, o.base, o.params)
        }
      }
      const res = await fetch(u, init)
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return await res.json()
    }
    // 测试连通性：优先模板的 probeUrl（如方舟 /api/v3/models），否则用余额接口/Base URL
    // 从响应体里提炼「业务层错误」：有些接口（如智谱额度）key 不对也返回 HTTP 200，
    // 真正的问题在 body 的 code/msg（例如「当前用户不存在coding plan」），必须报出来
    function apiBusinessError(data) {
      if (!data || typeof data !== 'object') return ''
      if (data.success === false || data.ok === false) {
        return String(data.msg || data.message || data.error || 'success=false').slice(0, 120)
      }
      const code = Number(data.code)
      if (isFinite(code) && code !== 0 && code !== 200 && data.msg) return String(data.msg).slice(0, 120)
      if (typeof data.error === 'string' && data.error) return data.error.slice(0, 120)
      if (data.error && typeof data.error === 'object' && data.error.message) return String(data.error.message).slice(0, 120)
      return ''
    }
    async function apiProbeModel(model) {
      if (!model) return { ok: false, error: '模型不存在' }
      const tpl = apiTemplateOf(model.provider) || {}
      if (model.id === API_BUILTIN_ID) {
        const r = await fetchBalance()
        return r.ok ? { ok: true, detail: '余额 ' + r.totalBalance + ' ' + (r.currency || 'CNY') } : { ok: false, error: r.error || r.code }
      }
      // Codex 模式：本地会话统计即「探活结果」，不需要网络与密钥
      if (tpl.kind === 'codex') {
        const cs = await codexSummaryEnsured(2500)
        const f = (n) => (n >= 100000000 ? (n / 100000000).toFixed(2) + '亿' : (n >= 10000 ? (n / 10000).toFixed(1).replace(/\.0$/, '') + '万' : String(Math.round(Number(n) || 0))))
        if (cs && cs.ok) {
          return { ok: true, detail: 'Codex 本地会话：今日 ' + f(cs.todayTokens) + ' · 本月 ' + f(cs.monthTokens) + ' · 累计 ' + f(cs.totalTokens) + ' tokens（' + cs.sessions + ' 个会话文件）' }
        }
        return { ok: false, error: (cs && cs.error) || '未找到 Codex 会话目录' }
      }
      const b = mergeNonEmpty(tpl.balance, model.balance) // 模型侧空串不再覆盖模板
      const base = String(model.baseUrl || '').replace(/\/+$/, '')
      // 声明了 POST 等非 GET 方法时，测试就直接打用户配置的余额接口（带同一个 body）——否则会拿 GET 去打一个只支持 POST 的地址、误报"测试失败"（probeUrl 多是 models 列表，body 不通用）。
      const nonGet = httpMethodOf(b) !== 'GET'
      const url = String(nonGet ? (b.url || tpl.probeUrl || '') : (tpl.probeUrl || b.url || (base ? base + '/v1/models' : ''))).replace('{base}', base)
      if (!url) return { ok: false, error: '没有可测试的接口（请填余额接口或 Base URL）' }
      // 仅向可信目的地附加凭据。
      const k = await keyForDestination(model, tpl, url)
      if (!k.key) return { ok: false, code: k.code, error: k.error }
      const key = k.key
      try {
        const data = await apiFetchJson(url, b.auth, key, { method: b.method, body: b.body, base: base, params: model.params })
        const bizErr = apiBusinessError(data)
        if (bizErr) return { ok: false, error: '测试失败: ' + bizErr }
        let detail = 'HTTP 200'
        if (data && Array.isArray(data.data)) detail = '可用模型 ' + data.data.length + ' 个'
        else if (data && data.data && Array.isArray(data.data.models)) detail = '可用模型 ' + data.data.models.length + ' 个'
        return { ok: true, detail: detail }
      } catch (err) {
        return { ok: false, error: '测试失败: ' + String((err && err.message) || err).slice(0, 140) }
      }
    }
    // 按字段匹配额度窗口，接口返回数组的顺序可能变化。
    function pickQuotaEntry(data, pick) {
      try {
        if (!pick || !pick.list) return null
        const arr = pickJsonPath(data, pick.list)
        if (!Array.isArray(arr)) return null
        const types = []
        if (pick.type) types.push(String(pick.type))
        if (Array.isArray(pick.types)) for (const t of pick.types) types.push(String(t))
        const unit = (pick.unit === undefined || pick.unit === null) ? null : Number(pick.unit)
        const number = (pick.number === undefined || pick.number === null) ? null : Number(pick.number)
        for (const it of arr) {
          if (!it || typeof it !== 'object') continue
          if (types.length && types.indexOf(String(it.type)) < 0) continue
          if (unit !== null && Number(it.unit) !== unit) continue
          if (number !== null && Number(it.number) !== number) continue
          return it
        }
        return null
      } catch (err) { return null }
    }
    async function fetchModelQuota(model) {
      if (!model) return { ok: false, error: '模型不存在' }
      const tpl = apiTemplateOf(model.provider) || {}
      // 模型条目也能覆盖额度配置 —— 厂商接口变动时用户可自救（不留空即覆盖）
      const q = mergeNonEmpty(tpl.quota, model.quota)
      if (!q || !q.url) return { ok: false, code: 'NO_QUOTA', error: '该厂商没有订阅额度接口' }
      const base = String(model.baseUrl || '').replace(/\/+$/, '')
      const url = String(q.url).replace('{base}', base)
      // 使用配置中的基础地址构造额度 URL 后再次检查目的地。
      const k = await keyForDestination(model, tpl, url)
      if (!k.key) return { ok: false, code: k.code, error: k.error }
      const key = k.key
      try {
        const data = await apiFetchJson(url, q.auth, key, { method: q.method, body: q.body, base: base, params: model.params })
        const bizErr = apiBusinessError(data)
        if (bizErr) return { ok: false, code: 'BIZ', error: bizErr }
        const j = q.json || {}
        const num = (v) => { const n = Number(v); return isFinite(n) ? n : null }
        // 若模板声明了顶层 pick（单窗口 + 数组筛选），先把取数根换成选中的那条
        const jroot = j.pick ? (pickQuotaEntry(data, j.pick) || {}) : data
        let usedPct = null, remainPct = null, resetAt = null, level = '', weeklyUsedPct = null
        if (j.percent) { const p = num(pickJsonPath(jroot, j.percent)); if (p !== null) usedPct = p }
        if (j.remainPct) {
          const p = num(pickJsonPath(jroot, j.remainPct))
          if (p !== null) { remainPct = p; if (usedPct === null) usedPct = Math.max(0, 100 - p) }
        }
        if (j.weeklyRemainPct) {
          const p = num(pickJsonPath(jroot, j.weeklyRemainPct))
          if (p !== null) weeklyUsedPct = Math.max(0, 100 - p)
        }
        if (j.remain && j.total) {
          const r0 = num(pickJsonPath(jroot, j.remain))
          const t0 = num(pickJsonPath(jroot, j.total))
          if (r0 !== null && t0) {
            remainPct = Math.max(0, Math.min(100, r0 / t0 * 100))
            usedPct = Math.max(0, 100 - remainPct)
          }
        }
        if (j.resetAt) resetAt = pickJsonPath(jroot, j.resetAt)
        if (j.resetAtMs) { const ms = num(pickJsonPath(jroot, j.resetAtMs)); if (ms !== null) resetAt = ms }
        if (j.level) level = String(pickJsonPath(data, j.level) || '')
        // 多窗口额度 —— 有些订阅额度接口一次返回多个窗口（如 OpenCode Go 的rolling / weekly / monthly），每个窗口各有「已用% + 重置时间」。模板用json.windows: [{ key, label, percent, resetAt }] 描述；这里归一成 windows 数组，并把第一个窗口回填成主窗口 usedPct / resetAt，保持原有单窗口链路的兼容。
        let windows = null
        if (Array.isArray(j.windows)) {
          const list = []
          for (const w of j.windows) {
            if (!w) continue
            // 每个窗口可以各自 pick 一条（智谱 5h=unit3 / 周=unit6），选中后以该条为取数根
            const wroot = w.pick ? (pickQuotaEntry(data, w.pick) || {}) : data
            let wp = w.percent ? num(pickJsonPath(wroot, w.percent)) : null
            if (wp !== null) wp = Math.max(0, Math.min(100, wp))
            let wr = null
            if (w.resetAt) {
              const rv = pickJsonPath(wroot, w.resetAt)
              if (rv !== undefined && rv !== null && rv !== '') wr = rv
            }
            if (wp === null && wr === null) continue
            list.push({ key: String(w.key || ''), label: String(w.label || ''), usedPct: wp, resetAt: wr })
          }
          if (list.length) windows = list
        }
        if (windows) {
          const w0 = windows[0]
          if (usedPct === null && w0.usedPct !== null) usedPct = w0.usedPct
          if (!resetAt && w0.resetAt !== null) resetAt = w0.resetAt
          if (weeklyUsedPct === null) {
            for (const w of windows) {
              if ((w.key === 'weekly' || w.label === '周') && w.usedPct !== null) { weeklyUsedPct = w.usedPct; break }
            }
          }
        }
        if (usedPct === null && remainPct === null && !resetAt && !windows) {
          return { ok: false, code: 'PARSE', error: '额度接口返回无法解析（字段路径不匹配）' }
        }
        return { ok: true, usedPct, remainPct, resetAt, level, weeklyUsedPct, windows }
      } catch (err) {
        return { ok: false, code: 'HTTP', error: '额度接口请求失败: ' + String((err && err.message) || err).slice(0, 140) }
      }
    }
    // 厂商回报「账号没有该订阅套餐」（如智谱的「当前用户不存在coding plan」）：
    // 对没订阅的用户这行没意义，标记 hide 让前端不显示（真正的网络/密钥错误不隐藏）
    function apiPlanNoPlan(msg) {
      const s = String(msg || '').toLowerCase()
      if (!s) return false
      return s.indexOf('coding plan') >= 0 || s.indexOf('不存在') >= 0 || s.indexOf('未订阅') >= 0 ||
        s.indexOf('not subscribed') >= 0 || s.indexOf('no plan') >= 0 || s.indexOf('no active') >= 0 ||
        s.indexOf('subscription') >= 0
    }
    // 取某模型余额：DeepSeek 复用既有官方链路；其余按模板/自定义描述请求并解析
    async function fetchModelBalance(model) {
      if (!model) return { ok: false, code: 'NO_MODEL', error: '模型不存在' }
      if (model.id === API_BUILTIN_ID) {
        const r = await fetchBalance()
        if (!r.ok) return r
        return { ok: true, remaining: Number(r.totalBalance), currency: r.currency || 'CNY' }
      }
      const tpl = apiTemplateOf(model.provider) || {}
      const b = mergeNonEmpty(tpl.balance, model.balance) // 模型侧空串不再覆盖模板
      if (!b.url) return { ok: false, code: 'NO_URL', error: '未配置余额接口地址' }
      const base = String(model.baseUrl || '').replace(/\/+$/, '')
      const url = String(b.url).replace('{base}', base)
      // 发送请求前核对凭据的实际目的地。
      const k = await keyForDestination(model, tpl, url)
      if (!k.key) return { ok: false, code: k.code, error: k.error }
      const key = k.key
      try {
        const data = await apiFetchJson(url, b.auth, key, { method: b.method, body: b.body, base: base, params: model.params })
        const j = b.json || {}
        let remaining = null
        let total = null
        let used = 0
        if (j.remaining) { const v = apiNum(pickJsonPath(data, j.remaining), j.scale); if (v !== null) remaining = v }
        if (j.total) { const v = apiNum(pickJsonPath(data, j.total), j.scale); if (v !== null) total = v }
        if (j.used) { const v = apiNum(pickJsonPath(data, j.used), j.scale); if (v !== null) used += v }
        if (b.usage && b.usage.url) {
          const u = b.usage
          // 用量查询为可选步骤，目的地未经信任时跳过。
          const usageUrl = String(u.url).replace('{base}', base)
          if (credentialMayGoTo(model, tpl, usageUrl)) {
          const d2 = await apiFetchJson(usageUrl, u.auth || b.auth, key)
          const j2 = u.json || {}
          if (j2.used) { const v = apiNum(pickJsonPath(d2, j2.used), j2.scale); if (v !== null) used += v }
          } else { warnCredDestinationOnce(usageUrl) }
        }
        if (remaining === null && total !== null) remaining = total - used
        if (remaining === null) return { ok: false, code: 'SHAPE', error: '接口返回里没找到配置的字段（检查 JSON 路径）' }
        return { ok: true, remaining, total, used, currency: model.currency || tpl.currency || 'CNY' }
      } catch (err) {
        return { ok: false, code: 'HTTP', error: '余额接口请求失败: ' + String((err && err.message) || err).slice(0, 160) }
      }
    }
    // 逐模型记录的骨架：跨天只重置「当日」字段，累计量（tokensTotal/tokensMonth）保留
    function apiUsageNewDay(cur, day, dayKey) {
      const prev = cur && typeof cur === 'object' ? cur : {}
      const mk = String(dayKey || '').slice(0, 7)
      return {
        day: day, dayStart: null, lastBalance: null, delta: 0, eventCost: 0, eventTokens: 0, currency: '',
        tokensTotal: Number(prev.tokensTotal) || 0,
        month: mk,
        tokensMonth: prev.month === mk ? (Number(prev.tokensMonth) || 0) : 0,
      }
    }
    // 逐模型余额差记账（与 DeepSeek 账本同口径：当天首次观测为基准，之后累加下降额）
    function apiRecordBalance(id, remaining) {
      try {
        const reg = readApiRegistry()
        reg.usage = reg.usage && typeof reg.usage === 'object' ? reg.usage : {}
        const day = todayKey()
        let cur = reg.usage[id]
        if (!cur || cur.day !== day) cur = apiUsageNewDay(cur, day, todayKey())
        if (typeof remaining === 'number' && isFinite(remaining)) {
          if (cur.dayStart === null || cur.dayStart === undefined) cur.dayStart = remaining
          if (typeof cur.lastBalance === 'number' && remaining < cur.lastBalance) cur.delta = addMoney(cur.delta, cur.lastBalance - remaining)
          cur.lastBalance = remaining
        }
        reg.usage[id] = cur
        writeApiRegistry(reg)
        return cur
      } catch (err) { return null }
    }
    // 今日已用：来源可能是「余额差」（厂商币种）或「会话事件金额」（已按自定义单价折算成人民币）。
    // 两种来源币种不同 → 返回值必须带上 currency，前端显示与阈值比较都按它走，
    // 否则 USD 单价的模型会把人民币数额渲染成 $、或拿两种单位直接比大小。
    function apiTodayUsage(id, modelCurrency) {
      const mcur = String(modelCurrency || 'CNY').toUpperCase() || 'CNY'
      try {
        const reg = readApiRegistry()
        const cur = reg.usage && reg.usage[id]
        if (!cur || cur.day !== todayKey()) return { amount: 0, source: 'none', currency: mcur }
        if (typeof cur.lastBalance === 'number' && isFinite(cur.lastBalance)) return { amount: preciseMoney(cur.delta || 0), source: 'balance', currency: mcur }
        return { amount: preciseMoney(Number(cur.eventCost) || 0), source: 'events', currency: 'CNY' }
      } catch (err) { return { amount: 0, source: 'none', currency: mcur } }
    }
    function apiUsageRaw(id) {
      try {
        const reg = readApiRegistry()
        return (reg.usage && reg.usage[id]) || null
      } catch (err) { return null }
    }
    // 额度「已用」：自动模式用会话 token 统计（不重置=累计-基准，每日=今日，每月=本月）
    function apiQuotaAutoUsed(id, q) {
      const u = apiUsageRaw(id) || {}
      const reset = (q && q.reset) || 'none'
      // 单位是「金额（元）」时自动统计意义不成立：自动累计的是 token，不是钱。
      // 这里直接回退成手动值（q.used），避免把 token 数当金额显示；界面上也约束为只能手动填写。
      if (q && q.unit === 'money' && (q.mode === 'auto' || q.mode === 'codex')) {
        return Math.round(Number(q.used) || 0)
      }
      // Codex 模式：已用 = Codex 本地会话统计的 token（按重置口径取今日/本月/累计）
      if (q && q.mode === 'codex') {
        const cs = codexSummaryCached()
        const base = Number(q.used) || 0
        if (!cs || !cs.ok) return base
        if (reset === 'daily') return Math.round(Number(cs.todayTokens) || 0)
        if (reset === 'monthly') return Math.round(Number(cs.monthTokens) || 0)
        const baseAt = Number(q.baseAt) || 0
        return Math.round(base + Math.max(0, (Number(cs.totalTokens) || 0) - baseAt))
      }
      if (reset === 'daily') return Math.round(Number(u.eventTokens) || 0)
      if (reset === 'monthly') return Math.round(Number(u.tokensMonth) || 0)
      const total = Number(u.tokensTotal) || 0
      const baseAt = Number(q && q.baseAt) || 0
      // used 在自动模式下表示「起始已用」（装机前已经用掉的部分）
      return Math.round((Number(q && q.used) || 0) + Math.max(0, total - baseAt))
    }
    // 会话事件归属：把某模型的 token 花费累加到注册表里匹配的模型（matchIds 子串匹配）
    function apiAttributeEvent(modelName, cost, tokens) {
      try {
        const name = String(modelName || '').toLowerCase()
        if (!name) return false
        const reg = readApiRegistry()
        let hit = null
        for (const m of reg.models) {
          if (!m || !m.id) continue
          const ids = Array.isArray(m.matchIds) && m.matchIds.length ? m.matchIds : [m.name, m.id]
          for (const s of ids) {
            const k = String(s || '').toLowerCase().trim()
            if (k && name.indexOf(k) >= 0) { hit = m; break }
          }
          if (hit) break
        }
        if (!hit) return false
        reg.usage = reg.usage && typeof reg.usage === 'object' ? reg.usage : {}
        const day = todayKey()
        let cur = reg.usage[hit.id]
        if (!cur || cur.day !== day) cur = apiUsageNewDay(cur, day, todayKey())
        cur.eventCost = addMoney(Number(cur.eventCost) || 0, Number(cost) || 0)
        cur.eventTokens = (Number(cur.eventTokens) || 0) + (Number(tokens) || 0)
        // 累计量：额度（资源包/订阅）按它算已用；跨天不清零
        const tk = Number(tokens) || 0
        cur.tokensTotal = (Number(cur.tokensTotal) || 0) + tk
        const mk = todayKey().slice(0, 7)
        if (cur.month !== mk) { cur.month = mk; cur.tokensMonth = 0 }
        cur.tokensMonth = (Number(cur.tokensMonth) || 0) + tk
        reg.usage[hit.id] = cur
        writeApiRegistry(reg)
        return true
      } catch (err) { return false }
    }
    // 删除模型：注册表 + 逐模型设置 + 所有泡泡里引用该模型的模块（含并列 A/B 与模块库）
    function apiDeleteModel(id) {
      const mid = String(id || '')
      if (!mid || mid === API_BUILTIN_ID) return { ok: false, error: '内置模型不可删除' }
      const reg = readApiRegistry()
      reg.models = reg.models.filter((m) => !(m && m.id === mid))
      if (reg.usage) delete reg.usage[mid]
      writeApiRegistry(reg)
      // 删除模型后同样失效单价缓存（它可能带着自定义单价）
      customPriceAt = 0
      let removed = 0
      try {
        const led = readUsageLedger()
        if (led.settings && led.settings.models && led.settings.models[mid]) {
          delete led.settings.models[mid]
          writeUsageLedger(led)
        }
      } catch (err) {}
      try {
        const cfg = loadBubbleConfig()
        let changed = false
        const stripItem = (obj) => {
          if (!obj || typeof obj !== 'object') return
          if (Array.isArray(obj.modules)) {
            const before = obj.modules.length
            obj.modules = obj.modules.filter((m) => !(m && m.modelId === mid))
            removed += before - obj.modules.length
            if (obj.modules.length !== before) changed = true
          }
          if (Array.isArray(obj.options)) {
            for (const o of obj.options) if (o && o.item) stripItem(o.item)
          }
        }
        // 泡泡步骤（含并列 A/B）
        if (Array.isArray(cfg.items)) for (const it of cfg.items) stripItem(it)
        // 模块库条目形态为 {id,name,module}
        if (Array.isArray(cfg.lib)) {
          for (let i = cfg.lib.length - 1; i >= 0; i--) {
            const lb = cfg.lib[i]
            if (lb && lb.module && lb.module.modelId === mid) { cfg.lib.splice(i, 1); changed = true; removed++; continue }
            if (lb && lb.module) stripItem(lb.module)
          }
        }
        if (changed) writeBubbleConfig(cfg)
      } catch (err) {}
      // 删掉的可能是最后一个 Codex 模型 → 立即重算「本机统计」是否启用（含清掉 2s 开关缓存）
      try { codexInvalidate() } catch (err) {}
      return { ok: true, removedModules: removed }
    }
    // 新增/更新模型；密钥（keyValue）若提供则写入 DSH 官方凭据
    // 自定义单价表刷新：把每个自定义 API 模型的 matchIds → 价格表映射进来，供 module 级 priceFor 使用
    // （priceFor 在模块作用域，读不到插件内的注册表，所以这里把结果写进 CUSTOM_PRICES）
    let customPriceAt = 0
    function refreshCustomPrices() {
      const now = Date.now()
      if (now - customPriceAt < 10000) return
      customPriceAt = now
      try {
        const map = {}
        const metaMap = {}
        for (const m of readApiRegistry().models) {
          // 内置模型（DeepSeek）跳过：它有自己的峰谷价表，不能被自定义单价覆盖
          if (!m || m.id === API_BUILTIN_ID) continue
          const pr = m && m.price
          if (!pr) continue
          const hit = Number(pr.hit), miss = Number(pr.miss), out = Number(pr.out)
          const ok = (v) => (isFinite(v) ? v : 0)
          if (!isFinite(hit) && !isFinite(miss) && !isFinite(out)) continue
          const table = { hit: [ok(hit), ok(hit)], miss: [ok(miss), ok(miss)], out: [ok(out), ok(out)] }
          const meta = { cur: String(pr.cur || 'CNY').toUpperCase(), rate: isFinite(Number(pr.rate)) ? Number(pr.rate) : 0 }
          const ids = Array.isArray(m.matchIds) && m.matchIds.length ? m.matchIds : [m.name, m.id]
          for (const s of ids) {
            const k = String(s || '').toLowerCase().trim()
            // 关键字过短（< 3 字符，如 pro/flash）极易误伤其它模型，直接忽略
            if (k && k.length >= 3) { map[k] = table; metaMap[k] = meta }
          }
        }
        CUSTOM_PRICES = map
        CUSTOM_PRICE_META = metaMap
      } catch (err) {}
    }
    async function apiSaveModel(input) {
      const p = input || {}
      const tpl = apiTemplateOf(p.provider)
      if (!tpl) return { ok: false, error: '未知的厂商模板' }
      const name = String(p.name || '').trim().slice(0, 30) || tpl.name
      const keyRef = String(p.keyRef || tpl.keyRef || '').trim().slice(0, 64) || tpl.keyRef
      // 校验允许的凭据名称。
      if (!/^[A-Za-z0-9_]{1,64}$/.test(keyRef)) return { ok: false, error: '凭据名只能包含字母、数字与下划线（≤64 字符）' }
      const id = p.id ? String(p.id) : ('api_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7))
      const reg = readApiRegistry()
      let model = reg.models.find((m) => m && m.id === id)
      if (!model) {
        model = { id, createdAt: Date.now() }
        reg.models.push(model)
      }
      model.name = name
      model.provider = p.provider
      model.currency = String(p.currency || tpl.currency || 'CNY').toUpperCase().slice(0, 8)
      model.keyRef = keyRef
      // 自定义地址必须经本机确认，才能接收已配置的凭据。
      if (p.allowCustomHost === true) model.allowCustomHost = true
      else if (p.allowCustomHost === false) delete model.allowCustomHost
      if (p.baseUrl !== undefined) model.baseUrl = String(p.baseUrl || '').slice(0, 300)
      // 请求体里可用的 `{占位符}`（如 {uuid}）—— 只允许标量，键名受限
      if (p.params && typeof p.params === 'object') {
        const pr = {}
        for (const k of Object.keys(p.params)) {
          if (!/^[A-Za-z_][A-Za-z0-9_]{0,30}$/.test(k)) continue
          const v = p.params[k]
          if (v === undefined || v === null || typeof v === 'object') continue
          pr[k] = String(v).slice(0, 300)
        }
        if (Object.keys(pr).length) model.params = pr
        else delete model.params
      }
      if (p.quota && typeof p.quota === 'object' && p.quota.json && typeof p.quota.json === 'object') {
        // 允许模型条目覆盖额度配置（厂商接口变动时用户可自救）。只收 JSON-safe 的形状，且路径字符串限长 —— 与模板同构，不做二次校验的滥用面。
        const qj = {}
        const pathOf = (v) => String(v || '').slice(0, 200)
        if (p.quota.url) qj.url = String(p.quota.url).slice(0, 500)
        if (p.quota.auth !== undefined) qj.auth = String(p.quota.auth || '').slice(0, 1000)
        const jin = p.quota.json
        for (const k of ['percent', 'remainPct', 'weeklyRemainPct', 'remain', 'total', 'resetAt', 'resetAtMs', 'level']) {
          if (jin[k]) qj[k] = pathOf(jin[k])
        }
        if (Array.isArray(jin.windows)) {
          qj.windows = jin.windows.slice(0, 6).map((w) => {
            const o = { key: String((w && w.key) || '').slice(0, 20), label: String((w && w.label) || '').slice(0, 20) }
            if (w && w.percent) o.percent = pathOf(w.percent)
            if (w && w.resetAt) o.resetAt = pathOf(w.resetAt)
            if (w && w.pick && typeof w.pick === 'object') {
              const pk = { list: pathOf(w.pick.list) }
              if (w.pick.type) pk.type = String(w.pick.type).slice(0, 40)
              if (Array.isArray(w.pick.types)) pk.types = w.pick.types.slice(0, 4).map((t) => String(t).slice(0, 40))
              if (w.pick.unit !== undefined) pk.unit = Number(w.pick.unit)
              if (w.pick.number !== undefined) pk.number = Number(w.pick.number)
              o.pick = pk
            }
            return o
          })
        }
        if (qj.url && (Object.keys(qj).length > 1)) model.quota = qj
      }
      if (p.balance && typeof p.balance === 'object') {
        // 空字段不写入（stripEmptyDeep）→ 模板默认值继续生效；全部为空时直接删掉 model.balance，等于"完全用模板"
        const balIn = stripEmptyDeep({
          url: String(p.balance.url || '').slice(0, 500),
          // auth 现在是「头名:值」列表，比单个 Authorization 值长 ⇒ 上限 200 → 1000
          auth: String(p.balance.auth || '').slice(0, 1000),
          // 可选的请求方法与请求体（留空 ⇒ 沿用模板/GET）
          method: String(p.balance.method || '').slice(0, 8).toUpperCase(),
          body: String(p.balance.body || '').slice(0, 4000),
          json: {
            remaining: String((p.balance.json && p.balance.json.remaining) || '').slice(0, 200),
            total: String((p.balance.json && p.balance.json.total) || '').slice(0, 200),
            used: String((p.balance.json && p.balance.json.used) || '').slice(0, 200),
            scale: isFinite(Number(p.balance.json && p.balance.json.scale)) ? Number(p.balance.json.scale) : undefined,
          },
        })
        if (balIn && Object.keys(balIn).length) model.balance = balIn
        else delete model.balance
        if (p.balance.usage && p.balance.usage.url) {
          model.balance = model.balance || {}
          model.balance.usage = stripEmptyDeep({
            url: String(p.balance.usage.url).slice(0, 500),
            auth: String(p.balance.usage.auth == null ? '' : p.balance.usage.auth).slice(0, 1000),
            json: { used: String((p.balance.usage.json && p.balance.usage.json.used) || '').slice(0, 200), scale: isFinite(Number(p.balance.usage.json && p.balance.usage.json.scale)) ? Number(p.balance.usage.json.scale) : undefined },
          })
        }
      }
      // 会话事件归属：默认用「模型名」和「id」做子串匹配，用户可另填
      // 自定义单价（元/百万 token）：缓存命中 / 未命中输入 / 输出。留空则沿用内置价目表
      if (p.price && typeof p.price === 'object') {
        const num = (v) => {
          const s = String(v === undefined || v === null ? '' : v).trim()
          if (s === '') return undefined
          return isFinite(Number(s)) ? Number(s) : undefined
        }
        const pr = { hit: num(p.price.hit), miss: num(p.price.miss), out: num(p.price.out) }
        const cur0 = String(p.price.cur || '').trim().toUpperCase().slice(0, 8)
        const rate0 = num(p.price.rate)
        const anyPrice = pr.hit !== undefined || pr.miss !== undefined || pr.out !== undefined
        // 校验（为什么：不校验的话，负数/超大值会算出荒谬金额；USD 缺汇率会被静默当人民币记账）
        const inRange = (v, max) => v === undefined || (v >= 0 && v <= max)
        if (!inRange(pr.hit, 1000000) || !inRange(pr.miss, 1000000) || !inRange(pr.out, 1000000)) {
          return { ok: false, error: '单价必须是 0–1000000 之间的数字（单位：币种/百万 token）' }
        }
        if (rate0 !== undefined && !(rate0 > 0 && rate0 <= 1000)) {
          return { ok: false, error: '汇率必须是 0–1000 之间的正数（元/USD）' }
        }
        if (anyPrice && cur0 === 'USD' && !(rate0 > 0)) {
          return { ok: false, error: '单价币种为美元时必须填写汇率（元/USD）' }
        }
        if (cur0) pr.cur = cur0
        if (rate0 !== undefined) pr.rate = rate0
        if (pr.hit === undefined && pr.miss === undefined && pr.out === undefined) delete model.price
        else model.price = pr
      } else if (p.price === null) {
        delete model.price
      }
      writeApiRegistry(reg)
      // 改完单价立即失效缓存：否则 refreshCustomPrices 的 10 秒节流会让新价最坏 10 秒后才生效
      customPriceAt = 0
      // 新增/编辑模型可能改变"有没有 Codex 模型"，让 Codex 统计开关与快照立刻重算
      try { codexInvalidate() } catch (err) {}
      let keySaved = false
      if (p.keyValue !== undefined && String(p.keyValue).length) {
        try {
          await ctx.credentials.set(keyRef, String(p.keyValue))
          keySaved = true
        } catch (err) {}
      }
      return { ok: true, id, keySaved }
    }
    // 列表（含实时余额与各模型提醒/预算）：余额并发取，失败只影响该项
    async function apiModelsPayload() {
      const models = apiAllModels()
      const settings = readUsageSettings()
      const out = []
      let codexStats = null // Codex 本地会话统计（机器级，多个 codex 模型共享，算一次）
      for (const m of models) {
        let entry = {
          id: m.id, name: m.name, provider: m.provider, currency: m.currency,
          keyRef: m.keyRef, builtin: !!m.builtin, baseUrl: m.baseUrl || '',
          // 向前端说明凭据因目标端点尚未受信而无法使用。
          needsHostConfirm: (() => {
            try {
              const tpl2 = apiTemplateOf(m.provider) || {}
              const b2 = mergeNonEmpty(tpl2.balance, m.balance) || {}
              const base2 = String(m.baseUrl || "").replace(/\/+$/, "")
              const u2 = String(tpl2.probeUrl || b2.url || "").replace("{base}", base2)
              return !!u2 && !credentialMayGoTo(m, tpl2, u2)
            } catch (err) { return false }
          })(),
          canAdjustBalance: canAdjustBuiltinBalance(m),
          matchIds: m.matchIds || [], settings: settings.models && settings.models[m.id] ? settings.models[m.id] : null,
          price: m.price || null,
          // 手动额度（订阅/资源包）：总量、单位、已用、重置周期；前端据此显示额度模块
          quota: (settings.models && settings.models[m.id] && settings.models[m.id].quota)
            ? Object.assign({}, settings.models[m.id].quota) : null,
          balance: null, todayUsage: null, todayUsageCurrency: null, usageSource: 'none', error: null,
        }
        // 自动模式的「已用」由 host 按会话 token 统计（前端不自己算）
        if (entry.quota) {
          entry.quota.autoUsed = apiQuotaAutoUsed(m.id, entry.quota)
          entry.quota.autoToday = Math.round(Number((apiUsageRaw(m.id) || {}).eventTokens) || 0)
        }
        // 把「接口描述」（url/请求头/字段）单独下发，供前端面板回填；
        // entry.balance 是数值，不能当描述用（否则面板保存会用空值覆盖描述）
        const tplE = apiTemplateOf(m.provider) || {}
        entry.balanceDesc = mergeNonEmpty(tplE.balance, m.balance) // 空串不覆盖模板把当前的凭据放行标志也下发 —— 前端勾选框要能显示现状，否则"看不到 → 保存时显式传 false"会把用户手改文件开的口子又关掉（反而更糟）。
        entry.allowCustomHost = m.allowCustomHost === true
        entry.params = (m.params && typeof m.params === 'object') ? m.params : null
        if (m.id === API_BUILTIN_ID) {
          entry.balanceMode = 'api'
          entry.hasBalanceApi = true
          try {
            const cred = await ctx.credentials.resolve(m.keyRef || 'DEEPSEEK_API_KEY')
            entry.hasKey = !!(cred && cred.value)
          } catch (err) {}
          try {
            const p = await getBalance()
            if (p && p.ok) {
              entry.balance = Number(p.totalBalance)
              const summary = daySummary(readUsageLedger(), todayKey())
              entry.currency = p.currency
              entry.todayUsage = summary.amount
              entry.todayUsageCurrency = summary.currency
              entry.usageSource = summary.source
              entry.usageLabel = summary.label
              entry.accounting = balanceSummary(readUsageLedger(), todayKey())
            } else if (p) entry.error = p.error || p.code || '余额获取失败'
          } catch (err) { entry.error = String((err && err.message) || err) }
        } else {
          let hasKey = false
          try {
            const cred = await ctx.credentials.resolve(m.keyRef || '')
            hasKey = !!(cred && cred.value)
          } catch (err) {}
          entry.hasKey = hasKey
          // 该模型实际生效的余额描述：模板默认 + 用户覆盖
          const tplM = apiTemplateOf(m.provider) || {}
          const balDesc = Object.assign({}, tplM.balance || {}, m.balance || {})
          const hasBalanceApi = !!String(balDesc.url || '').trim()
          entry.hasBalanceApi = hasBalanceApi
          entry.probeUrl = String(tplM.probeUrl || '')
          // 订阅额度（kind='quota' 的模板，如智谱/Kimi/MiniMax Coding）：前端据此显示额度行与模块
          entry.planSupport = !!tplM.quota
          // Codex 模式：不查余额、不需要密钥，直接给本地会话统计（今日/本月/累计/近7天）
          if (tplM.kind === 'codex') {
            // 这里能等：模型列表请求可以稍等一下在途扫描（最多 2.5s），但绝不触发同步扫描
            if (!codexStats) codexStats = await codexSummaryEnsured(2500)
            entry.codex = codexStats
            entry.hasKey = true
            entry.error = codexStats && codexStats.ok ? null
              : (codexStats && codexStats.disabled ? null : ((codexStats && codexStats.error) || '未找到 Codex 会话目录'))
          }
          // 没有余额接口的厂商（如火山方舟）：余额显示「—」，只用会话事件估算
          entry.balanceMode = hasBalanceApi ? 'api' : 'events'
          if (hasBalanceApi && hasKey) {
            const r = await fetchModelBalance(m)
            ledgerRequests.getStore()?.throwIfAborted()
            if (r && r.ok) {
              entry.balance = r.remaining
              if (r.currency) entry.currency = r.currency
              apiRecordBalance(m.id, r.remaining)
              const u = apiTodayUsage(m.id, entry.currency || m.currency)
              entry.todayUsage = u.amount
              entry.usageSource = u.source
              entry.todayUsageCurrency = u.currency
            } else if (r) {
              entry.error = r.error || r.code || '余额获取失败'
            }
          } else if (!hasBalanceApi) {
            entry.error = null // 无余额接口不算错误
          } else {
            entry.error = '未配置 ' + (m.keyRef || 'API key')
          }
          // 订阅额度：有额度接口 + 有 key 才请求；失败只影响 plan 字段
          if (tplM.quota && hasKey) {
            try {
              entry.plan = await fetchModelQuota(m)
              if (entry.plan && !entry.plan.ok && apiPlanNoPlan(entry.plan.error)) entry.plan.hide = true
            } catch (err) { entry.plan = { ok: false, error: String((err && err.message) || err) } }
          }
          if (entry.todayUsage === null) {
            const u2 = apiTodayUsage(m.id, entry.currency || m.currency)
            entry.todayUsage = u2.amount
            entry.usageSource = u2.source
            entry.todayUsageCurrency = u2.currency
          }
        }
        out.push(entry)
      }
      return {
        ok: true,
        builtinId: API_BUILTIN_ID,
        // 把模板的接口描述也下发（B 方案：前端选模板后直接回填这些字段）
        templates: Object.keys(API_TEMPLATES).map((k) => ({
          id: k, name: API_TEMPLATES[k].name, currency: API_TEMPLATES[k].currency,
          keyRef: API_TEMPLATES[k].keyRef, builtin: !!API_TEMPLATES[k].builtin,
          needsBaseUrl: !!API_TEMPLATES[k].needsBaseUrl,
          hasBalance: !!String((API_TEMPLATES[k].balance || {}).url || '').trim(),
          probeUrl: String(API_TEMPLATES[k].probeUrl || ''),
          kind: String(API_TEMPLATES[k].kind || 'balance'),
          balance: API_TEMPLATES[k].balance ? JSON.parse(JSON.stringify(API_TEMPLATES[k].balance)) : null,
          quota: API_TEMPLATES[k].quota ? JSON.parse(JSON.stringify(API_TEMPLATES[k].quota)) : null,
          matchIds: Array.isArray(API_TEMPLATES[k].matchIds) ? API_TEMPLATES[k].matchIds.slice(0, 12) : [],
          noBalanceApi: !!API_TEMPLATES[k].noBalanceApi,
          apiNote: String(API_TEMPLATES[k].apiNote || ''),
          sortKey: tplSortKey(API_TEMPLATES[k].name), // 下拉排序键（前端按它排）
        })),
        models: out,
      }
    }

    // Each currency/key has its own timed observation window. An increase is
    // recorded separately and never subtracts previously observed consumption.
    function recordLedgerUsage(currentBalance, currency, scope, at) {
      const led = readUsageLedger()
      observeBalance(led, { balance: currentBalance, currency, scope, at })
      pruneLedgerUsage(led)
      if (!writeUsageLedger(led)) throw new Error('账本保存失败，请检查 DSH 数据目录写入权限')
      return led
    }
    function ledgerTodayTotal(led) { return daySummary(led, todayKey()).amount }

    function publicBalance(payload) {
      const { accountTag, ...visible } = payload
      const led = readUsageLedger()
      const summary = daySummary(led, todayKey())
      const nowSec = Math.floor(Date.now() / 1000)
      return {
        ...visible, version: BUILD_VERSION, versionLabel: VERSION_LABEL, isPeak: isPeakTime(nowSec),
        // 峰谷切换点与节假日清单：前端倒计时要与宿主同源（否则法定节假日会算错切换点）
        peakNextChangeAt: nextPeakChangeAt(nowSec),
        peakHolidays: HOLIDAY_VALLEY_LIST,
        todayUsage: summary.amount, todayUsageCurrency: summary.currency,
        usageSource: summary.source, usageLabel: summary.label, usageMode: 'ledger',
        accounting: balanceSummary(led, todayKey()),
      }
    }

    function getBalance(force = false) {
      const now = Date.now()
      if (!force && balanceCache && now - balanceCache.at < BALANCE_TTL_MS) {
        return Promise.resolve(publicBalance(balanceCache.payload))
      }
      if (balanceInFlight) return balanceInFlight
      const pending = fetchBalance()
        .then((payload) => {
          ledgerRequests.getStore()?.throwIfAborted()
          if (payload.ok) {
            // 记账写入失败时仍可返回已经取得的余额。
            let ledgerError = ''
            try {
              recordLedgerUsage(payload.totalBalance, payload.currency, payload.accountTag, Date.parse(payload.updatedAt))
            } catch (err) {
              ledgerError = String((err && err.message) || err).slice(0, 160)
            }
            let visible
            try {
              visible = publicBalance(payload) // 读账本算今日已用/近 7 天
            } catch (err) {
              throw err // 账本读不出来（结构损坏等）→ 交给最外层 .catch，报 ok:false 并保留原记录
            }
            balanceCache = { at: Date.now(), payload } // 先缓存：之后即使记账失败，余额也继续显示
            return ledgerError ? { ...visible, ledgerError } : visible
          }
          if (payload.transient && balanceCache) {
            return { ...publicBalance(balanceCache.payload), stale: true, error: payload.error }
          }
          return publicBalance(payload)
        })
        .catch((err) => ({
          ok: false, code: 'ERROR',
          error: '余额服务异常: ' + String((err && err.message) || err).slice(0, 200),
        }))
        .finally(() => { if (balanceInFlight===pending) balanceInFlight=null })
      balanceInFlight=pending
      return balanceInFlight
    }

    disposers.push(registerLedgerRoute({
      kind: 'exact',
      path: '/dsh-whale/balance.json',
      handler: async (req, res) => {
        try {
          const refresh = new URL(req.url || '/', 'http://localhost').searchParams.get('refresh') === '1'
          const payload = await getBalance(refresh)
          res.writeHead(200, JSON_HEADERS)
          // 成功失败都带上版本 ⇒ 客户端不必依赖"余额成功"才拿到版号
          res.end(JSON.stringify(Object.assign({}, payload, { version: BUILD_VERSION, versionLabel: VERSION_LABEL })))
        } catch (err) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, code: 'ERROR', error: String((err && err.message) || err).slice(0, 200), version: BUILD_VERSION, versionLabel: VERSION_LABEL }))
        }
      },
    }))

    disposers.push(registerLedgerRoute({
      kind: 'exact',
      path: '/dsh-whale/last-turn.json',
      handler: (req, res) => {
        // 返回最近一轮已完成的对话消耗；seq 递增供前端判断「新的一轮」
        const payload = lastTurn
          ? { ok: true, seq: lastTurnSeq, turn: lastTurn.turn, amount: lastTurn.amount, tokens: lastTurn.tokens, ts: lastTurn.ts }
          : { ok: true, seq: 0, turn: null, amount: null, tokens: null, ts: null }
        res.writeHead(200, JSON_HEADERS)
        res.end(JSON.stringify(payload))
      },
    }))
    disposers.push(registerLedgerRoute({
      kind: 'exact',
      path: '/dsh-whale/usage-records.json',
      handler: async (req, res) => {
        try {
          // Reports read the committed ledger. Replaying cached balance samples
          // here could roll back a correction or create a false midnight baseline.
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(usageRecordsPayload()))
        } catch (err) {
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err) }))
        }
      },
    }))
    disposers.push(registerLedgerRoute({
      kind: 'exact',
      path: '/dsh-whale/balance-adjustments.json',
      handler: async (req, res) => {
        try {
          // 先核对身份再碰余额或账本：必须是唯一且明确的 DeepSeek（内置）。
          // 新增厂商模板不会自动继承这个能力，也拒绝其它模型读写校正。
          const targetIds = new URL(req.url || '/', 'http://localhost').searchParams.getAll('modelId')
          const targetModelId = targetIds.length === 1 ? targetIds[0] : null
          if (targetModelId !== API_BUILTIN_ID || !canAdjustBuiltinBalance(apiModelById(targetModelId))) {
            const error = new Error('余额校正仅支持 DeepSeek（内置），请从该模型的设置菜单进入')
            error.status = 403
            throw error
          }
          if (req.method === 'PUT') {
            const input = JSON.parse(await readBodyMax(req, 8192))
            if (!input || typeof input !== 'object') throw new Error('校正内容无效')
            if (input.modelId !== targetModelId) {
              const error = new Error('校正请求的模型不匹配，仅支持 DeepSeek（内置）')
              error.status = 403
              throw error
            }
            if (input.day === todayKey()) {
              const fresh = await getBalance(true)
              if (!fresh.ok || fresh.stale) {
                res.writeHead(503, JSON_HEADERS)
                res.end(JSON.stringify({ ok: false, error: '暂时无法刷新余额，请稍后再保存校正' }))
                return
              }
            }
            const led = readUsageLedger()
            const summary = reconcileBalance(led, input)
            if (!writeUsageLedger(led)) throw new Error('校正保存失败，请检查 DSH 数据目录写入权限')
            balanceCache = null
            res.writeHead(200, JSON_HEADERS)
            res.end(JSON.stringify({ ok: true, summary }))
            return
          }
          if (req.method !== 'GET' && req.method !== undefined) {
            res.writeHead(405, { ...JSON_HEADERS, Allow: 'GET, PUT' })
            res.end(JSON.stringify({ ok: false, error: '不支持的请求方法' }))
            return
          }
          const fresh = await getBalance(true)
          const led = readUsageLedger()
          const days = accountingDays(led).sort().reverse().map(day => balanceSummary(led, day))
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify({
            ok: true, days, today: todayKey(), fresh: !!fresh.ok && !fresh.stale,
            error: !fresh.ok || fresh.stale ? (fresh.error || '余额暂未刷新') : null,
          }))
        } catch (err) {
          res.writeHead(err.status || 400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 240) }))
        }
      },
    }))

    // 自定义 API 模型：GET 列表（含实时余额/今日已用/各模型提醒预算）
    // POST {action: save|delete|set-key|delete-key|model-settings}
    disposers.push(registerLedgerRoute({
      kind: 'exact',
      path: '/dsh-whale/api-models.json',
      handler: async (req, res) => {
        try {
          if (req.method === 'PUT' || req.method === 'POST') {
            const body = await readBody(req)
            const parsed = JSON.parse(body || '{}')
            const action = String((parsed && parsed.action) || 'save')
            if (action === 'delete') {
              const r = apiDeleteModel(parsed.id)
              const list = await apiModelsPayload()
              res.writeHead(r.ok ? 200 : 400, JSON_HEADERS)
              res.end(JSON.stringify({ ...r, models: list.models }))
              return
            }
            if (action === 'probe') {
              // 只做只读连通性测试（如方舟 /api/v3/models），不消耗 token
              const m0 = apiModelById(parsed.id)
              const pr = await apiProbeModel(m0)
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify(pr))
              return
            }
            if (action === 'set-key' || action === 'delete-key') {
              const ref = String(parsed.keyRef || '').trim()
              if (!ref) throw new Error('bad keyRef')
              const svc = ctx.credentials
              if (action === 'set-key') {
                await svc.set(ref, String(parsed.keyValue || ''))
              } else if (typeof svc.unset === 'function') {
                // 普通密钥存在凭据文档的 refs 段：必须用 unset 才能真正删除
                // （deleteRecord 只处理 records 段的结构化记录，对 refs 会静默返回）
                await svc.unset(ref)
              } else {
                await svc.deleteRecord(ref)
              }
              res.writeHead(200, JSON_HEADERS)
              res.end(JSON.stringify({ ok: true }))
              return
            }
            if (action === 'model-settings') {
              const r = writeUsageSettings({ modelSettings: { id: String(parsed.id || ''), alert: parsed.alert, budget: parsed.budget, quota: parsed.quota } })
              res.writeHead(r.ok ? 200 : 400, JSON_HEADERS)
              res.end(JSON.stringify(r))
              return
            }
            // 注意：keyValue 在提交体上（不在 model 里），必须合并进去，
            // 否则前端面板里填的 API key 会被丢弃（密钥永远存不进去）
            const r = await apiSaveModel({ ...(parsed.model || parsed), keyValue: parsed.keyValue })
            const list2 = await apiModelsPayload()
            res.writeHead(r.ok ? 200 : 400, JSON_HEADERS)
            res.end(JSON.stringify({ ...r, models: list2.models }))
            return
          }
          const payload = await apiModelsPayload()
          res.writeHead(200, JSON_HEADERS)
          res.end(JSON.stringify(payload))
        } catch (err) {
          res.writeHead(400, JSON_HEADERS)
          res.end(JSON.stringify({ ok: false, error: String((err && err.message) || err).slice(0, 200) }))
        }
      },
    }))

    disposers.push(profile.onPluginChange(()=>{
      const next=generation(profile.read(),'ledger')
      if (next===ledgerGeneration) return
      ledgerGeneration=next
      ledgerController.abort()
      ledgerController=new AbortController()
      balanceCache=balanceInFlight=null
      turnAggs.clear()
      codexRearmPrewarm(false)
    }),()=>ledgerController.abort())
    return {handleSessionEvent,readUsageSettings,writeUsageSettings,codexInvalidate,
      dropSession:id=>turnAggs.delete(id),invalidateBalance:()=>{balanceCache=null}}
}
