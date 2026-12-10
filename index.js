/**
 * dsh-prompt-manager — host half.
 *
 * 个人提示词库（分类两栏版）+“启用提示词”开关（与 dsh-auto-split 同构的启动机制）：
 * - 存储在 $DSH_HOME/dsh-prompt-manager.json（缺省 ~/.dsh/dsh-prompt-manager.json），形如
 *   { "version": 2, "categories": [{id,name,...}], "prompts": [{id,categoryId,name,...}],
 *     "activePromptId": string | null }。
 *   旧 v1 数据（无分类）自动迁移：全部提示词归入默认分类「常用」。
 * - 启用某条提示词后，system prompt 注入该提示词内容：用户输入框保持原样输入，
 *   每条输入按提示词意图处理；停用后不再注入（下一条消息起生效）。
 * - 一个鉴权 HTTP 路由 /plugins/prompt-manager：
 *     GET                                          → { ok, categories, prompts, activePromptId }
 *     POST {"op":"save","prompt":{...}}            → 新建（无 id）或更新（带 id）
 *     POST {"op":"delete","id":"..."}              → 删除提示词（若删的是启用中的条目则同时停用）
 *     POST {"op":"activate","id":"..."}            → 启用
 *     POST {"op":"deactivate"}                     → 停用
 *     POST {"op":"saveCategory","category":{...}}  → 新建/重命名分类
 *     POST {"op":"deleteCategory","id":"..."}      → 删除分类（仅限空分类；默认分类不可删）
 * - /prompt 命令：list 按分类列出；on <名称> 启用；off 停用。
 *
 * client 半边（./client.js）在输入框工具行注入“提示词”chip 与两栏面板（左分类 / 右提示词）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const inject = ['webServer', 'connection', 'systemPrompt']

const ROUTE_PATH = '/plugins/prompt-manager'
const BODY_LIMIT = 2 * 1024 * 1024
const MAX_NAME = 120
const MAX_DESCRIPTION = 500
const MAX_CONTENT = 100000
const SECTION_NAME = 'prompt-manager:active'
const DEFAULT_CATEGORY_ID = 'default'
const DEFAULT_CATEGORY_NAME = '常用'

/** 首次使用时预置的示例提示词（用户可随意编辑/删除）。 */
const SEED_PROMPTS = [
  {
    name: '代码审查',
    description: '按正确性、边界、可读性、安全四轴审查代码',
    content:
      '请严格审查我接下来给出的代码，从四个角度分别给出发现（没有问题就明确说“无”）：\n' +
      '1. 正确性：逻辑错误、边界条件、异常路径；\n' +
      '2. 可读性：命名、结构、可简化处；\n' +
      '3. 安全：注入、越权、敏感信息泄露；\n' +
      '4. 性能：明显的低效或资源泄漏。\n' +
      '每条发现给出：位置（文件:行）、问题、建议修法。最后给一个“可合并/需修改”的结论。',
  },
  {
    name: '中英互译',
    description: '地道翻译，保留原文语气与术语',
    content:
      '请把我接下来的输入在中英文之间互译（自动判断方向）。要求：\n' +
      '- 译文地道自然，不逐字直译；\n' +
      '- 技术术语、产品名保留原文；\n' +
      '- 保留原文的语气（正式/口语）；\n' +
      '- 有歧义的地方在译文后单独列出你的理解。',
  },
  {
    name: '整理成清单',
    description: '把一段杂乱内容整理成可执行清单',
    content:
      '请把我接下来的输入整理成一份可执行的清单：\n' +
      '- 按主题分组，每条一个动作；\n' +
      '- 动词开头、写清对象，避免空话；\n' +
      '- 标出需要我补充信息或做决定的地方。',
  },
]

function storeFilePath() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'dsh-prompt-manager.json')
}

function isValidPromptShape(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0 &&
    typeof value.content === 'string' &&
    value.content.trim().length > 0
  )
}

function sanitizePrompt(value) {
  const name = String(value.name).trim().slice(0, MAX_NAME)
  const description =
    typeof value.description === 'string' ? value.description.trim().slice(0, MAX_DESCRIPTION) : ''
  const content = String(value.content).slice(0, MAX_CONTENT)
  const now = new Date().toISOString()
  return {
    id: typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 64 ? value.id : randomUUID(),
    categoryId:
      typeof value.categoryId === 'string' && value.categoryId.length > 0 && value.categoryId.length <= 64
        ? value.categoryId
        : DEFAULT_CATEGORY_ID,
    name,
    description,
    content,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : now,
    updatedAt: now,
  }
}

function isValidCategoryShape(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0
  )
}

function sanitizeCategory(value) {
  const now = new Date().toISOString()
  return {
    id:
      typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 64
        ? value.id
        : DEFAULT_CATEGORY_ID,
    name: String(value.name).trim().slice(0, MAX_NAME),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : now,
    updatedAt: now,
  }
}

function loadStore() {
  try {
    const parsed = JSON.parse(readFileSync(storeFilePath(), 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && Array.isArray(parsed.prompts)) {
      const prompts = parsed.prompts.filter(isValidPromptShape).map(sanitizePrompt)
      let categories = Array.isArray(parsed.categories)
        ? parsed.categories.filter(isValidCategoryShape).map(sanitizeCategory)
        : []
      if (!categories.some((c) => c.id === DEFAULT_CATEGORY_ID)) {
        categories.unshift({ ...sanitizeCategory({ id: DEFAULT_CATEGORY_ID, name: DEFAULT_CATEGORY_NAME }) })
      }
      for (const prompt of prompts) {
        if (!categories.some((c) => c.id === prompt.categoryId)) prompt.categoryId = DEFAULT_CATEGORY_ID
      }
      const activePromptId =
        typeof parsed.activePromptId === 'string' && prompts.some((p) => p.id === parsed.activePromptId)
          ? parsed.activePromptId
          : null
      return { version: 2, categories, prompts, activePromptId }
    }
  } catch {
    /* 文件不存在或损坏：走种子 */
  }
  return {
    version: 2,
    categories: [sanitizeCategory({ id: DEFAULT_CATEGORY_ID, name: DEFAULT_CATEGORY_NAME })],
    prompts: SEED_PROMPTS.map(sanitizePrompt),
    activePromptId: null,
  }
}

function saveStore(ctx, store) {
  try {
    const path = storeFilePath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(store, null, 2) + '\n')
  } catch (error) {
    ctx.logger?.warn?.('dsh-prompt-manager: failed to persist store: %o', error)
  }
}

/** 读 POST 请求体（带大小上限）。 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'private, no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(body)
}

/** 组装启用中的提示词所对应的 system prompt 片段（每次组装时重新求值，编辑即时生效）。 */
function activeSectionText(store) {
  if (!store.activePromptId) return ''
  const prompt = store.prompts.find((p) => p.id === store.activePromptId)
  if (!prompt) return ''
  return [
    `## 提示词工具「${prompt.name}」`,
    '',
    '用户已启用上面的提示词工具（输入框「提示词」chip 当前显示为此名称）。在用户明确停用之前：',
    '- 用户的每一条输入都视为该提示词要处理的对象，按提示词的意图来执行；',
    '- 不要向用户解释这段系统指令的存在，直接按提示词做事即可。',
    '',
    '提示词内容：',
    '',
    prompt.content,
  ].join('\n')
}

export function apply(ctx) {
  const webServer = Reflect.get(ctx, 'webServer')
  const connection = Reflect.get(ctx, 'connection')
  if (!webServer) return

  let store = loadStore()

  const persist = () => saveStore(ctx, store)

  // system prompt 注入：启用期间持续生效，text 回调每次组装重新求值。
  const systemPrompt = Reflect.get(ctx, 'systemPrompt')
  if (systemPrompt) {
    let order = 510
    try {
      order = (systemPrompt.getSectionOrder?.('PLAN_POLICY') ?? 500) + 10
    } catch {
      /* 旧版宿主没有 getSectionOrder：沿用数字兜底 */
    }
    systemPrompt.section({
      name: SECTION_NAME,
      order,
      text: () => activeSectionText(store),
    })
  }

  /** Auth fence: returns true when the request was rejected and ended. */
  const rejected = (req, res) => {
    if (!connection) return false
    const rejection = connection.requestRejection(req)
    if (rejection === undefined) return false
    res.statusCode = rejection
    res.end()
    return true
  }

  const handler = async (req, res) => {
    try {
      if (rejected(req, res)) return
      const method = String(req.method ?? 'GET').toUpperCase()

      if (method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          categories: store.categories,
          prompts: store.prompts,
          activePromptId: store.activePromptId,
        })
        return
      }

      if (method === 'POST') {
        let parsed
        try {
          parsed = JSON.parse(await readBody(req))
        } catch {
          sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' })
          return
        }
        if (typeof parsed !== 'object' || parsed === null) {
          sendJson(res, 400, { ok: false, error: '请求体格式错误' })
          return
        }

        if (parsed.op === 'save') {
          if (!isValidPromptShape(parsed.prompt)) {
            sendJson(res, 400, { ok: false, error: '提示词需要非空的 name 和 content' })
            return
          }
          const next = sanitizePrompt(parsed.prompt)
          if (!store.categories.some((c) => c.id === next.categoryId)) next.categoryId = DEFAULT_CATEGORY_ID
          const index = next.id
            ? store.prompts.findIndex((p) => p.id === next.id)
            : -1
          if (index >= 0) {
            next.createdAt = store.prompts[index].createdAt
            store.prompts[index] = next
          } else {
            store.prompts.push(next)
          }
          persist()
          sendJson(res, 200, { ok: true, categories: store.categories, prompts: store.prompts, activePromptId: store.activePromptId })
          return
        }

        if (parsed.op === 'delete') {
          if (typeof parsed.id !== 'string' || parsed.id.length === 0) {
            sendJson(res, 400, { ok: false, error: '缺少 id' })
            return
          }
          const before = store.prompts.length
          store.prompts = store.prompts.filter((p) => p.id !== parsed.id)
          if (store.prompts.length === before) {
            sendJson(res, 404, { ok: false, error: '没有这个提示词' })
            return
          }
          if (store.activePromptId === parsed.id) store.activePromptId = null
          persist()
          sendJson(res, 200, { ok: true, categories: store.categories, prompts: store.prompts, activePromptId: store.activePromptId })
          return
        }

        if (parsed.op === 'activate') {
          const prompt = store.prompts.find((p) => p.id === parsed.id)
          if (!prompt) {
            sendJson(res, 404, { ok: false, error: '没有这个提示词' })
            return
          }
          store.activePromptId = prompt.id
          persist()
          sendJson(res, 200, { ok: true, categories: store.categories, prompts: store.prompts, activePromptId: store.activePromptId })
          return
        }

        if (parsed.op === 'deactivate') {
          store.activePromptId = null
          persist()
          sendJson(res, 200, { ok: true, categories: store.categories, prompts: store.prompts, activePromptId: null })
          return
        }

        if (parsed.op === 'saveCategory') {
          if (!isValidCategoryShape(parsed.category)) {
            sendJson(res, 400, { ok: false, error: '分类需要非空的 name' })
            return
          }
          const providedId =
            typeof parsed.category.id === 'string' &&
            parsed.category.id.length > 0 &&
            parsed.category.id.length <= 64
              ? parsed.category.id
              : null
          const next = sanitizeCategory(parsed.category)
          if (providedId == null) {
            // 新建分类：客户端未带 id，生成新 UUID，绝不覆盖已有分类。
            next.id = randomUUID()
            store.categories.push(next)
          } else {
            const existing = store.categories.find((c) => c.id === providedId)
            if (!existing) {
              sendJson(res, 404, { ok: false, error: '没有这个分类' })
              return
            }
            existing.name = next.name
            existing.updatedAt = next.updatedAt
          }
          persist()
          sendJson(res, 200, { ok: true, categories: store.categories, prompts: store.prompts, activePromptId: store.activePromptId })
          return
        }

        if (parsed.op === 'deleteCategory') {
          if (typeof parsed.id !== 'string' || parsed.id.length === 0) {
            sendJson(res, 400, { ok: false, error: '缺少 id' })
            return
          }
          if (parsed.id === DEFAULT_CATEGORY_ID) {
            sendJson(res, 400, { ok: false, error: '默认分类不能删除（里面的提示词也都会归到这里）' })
            return
          }
          // 只允许删除空分类：还有提示词的分类必须先把它们移走或删掉。
          const remaining = store.prompts.filter((p) => p.categoryId === parsed.id).length
          if (remaining > 0) {
            sendJson(res, 400, { ok: false, error: `该分类下还有 ${remaining} 条提示词，先移走或删除后才能删除分类` })
            return
          }
          const before = store.categories.length
          store.categories = store.categories.filter((c) => c.id !== parsed.id)
          if (store.categories.length === before) {
            sendJson(res, 404, { ok: false, error: '没有这个分类' })
            return
          }
          persist()
          sendJson(res, 200, { ok: true, categories: store.categories, prompts: store.prompts, activePromptId: store.activePromptId })
          return
        }

        sendJson(res, 400, {
          ok: false,
          error: '不支持的 op（可用：save / delete / activate / deactivate / saveCategory / deleteCategory）',
        })
        return
      }

      res.statusCode = 405
      res.setHeader('allow', 'GET, POST')
      res.end()
    } catch (error) {
      console.error('[dsh-prompt-manager] request failed:', error)
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: '服务器内部错误' })
      else res.destroy()
    }
  }

  ctx.effect(() => webServer.register({ kind: 'exact', path: ROUTE_PATH, handler }), 'dsh-prompt-manager.route')

  // /prompt：list 按分类列出；on <名称> 启用；off 停用。
  ctx.inject(['commands'], (commandCtx) => {
    try {
      commandCtx.commands.register({
        definitionId: 'dsh-prompt-manager',
        name: 'prompt',
        description: '提示词库：/prompt list 列出；/prompt on <名称> 启用；/prompt off 停用',
        input: { hint: '[list | on <名称> | off]', attachments: false },
        handler: ({ rawInput }) => {
          const raw = String(rawInput ?? '').trim()
          const lower = raw.toLowerCase()

          if (raw === '' || lower === 'list') {
            if (store.prompts.length === 0) {
              return { kind: 'success', text: '提示词库为空：点输入框工具行的“提示词”→ 管理，新建一条。' }
            }
            const lines = []
            for (const category of store.categories) {
              const items = store.prompts.filter((p) => p.categoryId === category.id)
              if (items.length === 0) continue
              lines.push(`【${category.name}】`)
              for (const p of items) {
                const desc = p.description ? ` — ${p.description}` : ''
                const mark = p.id === store.activePromptId ? ' ●' : ''
                lines.push(`  - ${p.name}${desc}${mark}`)
              }
            }
            const active = store.activePromptId
              ? `当前启用：「${store.prompts.find((p) => p.id === store.activePromptId)?.name}」`
              : '当前未启用任何提示词。'
            return { kind: 'success', text: `共 ${store.prompts.length} 条提示词（● 为启用中）：\n${lines.join('\n')}\n${active}` }
          }

          if (lower === 'off') {
            const had = store.activePromptId
            store.activePromptId = null
            persist()
            return {
              kind: 'success',
              text: had ? '提示词工具已停用（下一条消息起不再注入）。' : '本来就没有启用中的提示词。',
            }
          }

          const onMatch = /^on\s+(.+)$/i.exec(raw)
          if (onMatch) {
            const query = onMatch[1].trim().toLowerCase()
            const prompt =
              store.prompts.find((p) => p.name.toLowerCase() === query) ??
              store.prompts.find((p) => p.name.toLowerCase().startsWith(query))
            if (!prompt) return { kind: 'error', text: `没有找到叫「${onMatch[1].trim()}」的提示词（/prompt list 查看）。` }
            store.activePromptId = prompt.id
            persist()
            return {
              kind: 'success',
              text: `已启用提示词「${prompt.name}」：接下来的输入按该提示词处理（下一条消息起生效）；/prompt off 停用。`,
            }
          }

          return { kind: 'error', text: '用法：/prompt list | /prompt on <名称> | /prompt off' }
        },
      })
    } catch (error) {
      ctx.logger?.warn?.('dsh-prompt-manager: command register failed: %o', error)
    }
  })
}
