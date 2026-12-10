/**
 * dsh-prompt-manager — client half (web).
 *
 * 在输入框工具行（conversation.input.left 槽）注入“提示词”chip：
 * - 点击 chip：未启用时弹面板选词；已启用时点击 chip 直接停用（无需进面板）；
 * - 选词模式：点击某条提示词即“启用”它。启用后 chip 显示
 *   「提示词·<名称>」高亮态：输入框保持原样输入，宿主半边把该提示词注入
 *   system prompt 处理你的每条输入（与 dsh-auto-split 同构的启动机制）；
 * - 管理模式：左右两栏都可维护——左栏新建/重命名/删除分类，右栏新建/编辑/
 *   删除提示词（左栏选中哪个分类，新提示词就保存到哪个分类下）。
 * 数据走宿主半边的 /plugins/prompt-manager 路由（同源 Cookie 鉴权），持久化在宿主侧。
 */
window.__ModuleLoader__.load({
  id: 'dsh-prompt-manager',
  factory(require) {
    const React = require('react')
    const { useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    let createPortal = null
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      /* 没有 react-dom 时面板就地渲染（position:fixed 也能浮出） */
    }

    const ROUTE = '/plugins/prompt-manager'
    const STYLE_ID = 'dsh-prompt-manager-style'
    const ALL_CATS = '__all'

    /** 统一请求：返回 { categories, prompts, activePromptId }。 */
    async function requestJson(input, init) {
      const response = await fetch(input, init)
      if (!response.ok) {
        let detail = `HTTP ${response.status}`
        try {
          const body = await response.json()
          if (body && typeof body.error === 'string') detail = body.error
        } catch {
          /* 非 JSON 错误体 */
        }
        throw new Error(detail)
      }
      const payload = await response.json()
      if (!payload || payload.ok !== true) {
        throw new Error((payload && payload.error) || '请求失败')
      }
      return {
        categories: Array.isArray(payload.categories) ? payload.categories : [],
        prompts: Array.isArray(payload.prompts) ? payload.prompts : [],
        activePromptId: payload.activePromptId ?? null,
      }
    }

    function apiList() {
      return requestJson(`${ROUTE}?t=${Date.now()}`, { credentials: 'same-origin' })
    }

    function apiPost(body) {
      return requestJson(ROUTE, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    }

    function ListGlyph() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'currentColor', 'aria-hidden': 'true' },
        h('path', {
          d: 'M2.5 3.5A1.5 1.5 0 0 1 4 2h5.5A1.5 1.5 0 0 1 11 3.5v9A1.5 1.5 0 0 1 9.5 14H4a1.5 1.5 0 0 1-1.5-1.5v-9Z',
          opacity: '0.9',
        }),
        h('path', {
          d: 'M12.3 3.1a1.5 1.5 0 0 1 1.2 1.47v7.86a1.5 1.5 0 0 1-1.2 1.47V3.1Z',
          opacity: '0.5',
        }),
        h('path', {
          d: 'M5.2 5.4h3.4M5.2 8h3.4M5.2 10.6h2.2',
          stroke: 'currentColor',
          strokeWidth: '1.2',
          strokeLinecap: 'round',
          fill: 'none',
          opacity: '0.9',
        }),
      )
    }

    function truncateName(name) {
      const text = String(name ?? '')
      return text.length > 10 ? `${text.slice(0, 10)}…` : text
    }

    function PromptChip() {
      const [open, setOpen] = useState(false)
      const [mode, setMode] = useState('pick') // 'pick' | 'manage'
      const [categories, setCategories] = useState(null)
      const [prompts, setPrompts] = useState(null)
      const [activeId, setActiveId] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [anchor, setAnchor] = useState(null)
      const [chipBusy, setChipBusy] = useState(false)
      const chipBusyRef = useRef(false)
      const chipRef = useRef(null)
      const panelRef = useRef(null)

      const applyResponse = ({ categories: cats, prompts: list, activePromptId }) => {
        setCategories(cats)
        setPrompts(list)
        setActiveId(activePromptId)
      }

      const reload = () => {
        setLoadError(null)
        apiList()
          .then(applyResponse)
          .catch((error) => {
            setLoadError(error instanceof Error ? error.message : String(error))
          })
      }

      // 首次挂载拉一次（数量/启用态）；每次打开面板刷新。
      useEffect(() => {
        if (prompts === null) reload()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      useEffect(() => {
        if (open) reload()
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [open])

      // 面板外点击 / Esc 关闭。
      useEffect(() => {
        if (!open) return
        const onDown = (event) => {
          const target = event.target
          if (
            panelRef.current && !panelRef.current.contains(target) &&
            chipRef.current && !chipRef.current.contains(target)
          ) {
            setOpen(false)
          }
        }
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('mousedown', onDown, true)
        document.addEventListener('keydown', onKey, true)
        return () => {
          document.removeEventListener('mousedown', onDown, true)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [open])

      const togglePanel = () => {
        if (open) {
          setOpen(false)
          return
        }
        const rect = chipRef.current?.getBoundingClientRect()
        setAnchor(rect ? { left: rect.left, top: rect.top } : null)
        setMode('pick')
        setOpen(true)
      }

      /** 面板里点击某条提示词：未启用→启用；已启用→停用。 */
      const togglePrompt = (prompt, busyRef, setBusy, setError) => {
        if (busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setError(null)
        apiPost(prompt.id === activeId ? { op: 'deactivate' } : { op: 'activate', id: prompt.id })
          .then((state) => {
            busyRef.current = false
            setBusy(false)
            applyResponse(state)
            setOpen(false)
          })
          .catch((error) => {
            busyRef.current = false
            setBusy(false)
            setError(error instanceof Error ? error.message : String(error))
          })
      }

      /** chip 上直接停用：不进面板，点一下就关。 */
      const stopFromChip = () => {
        if (chipBusyRef.current) return
        chipBusyRef.current = true
        setChipBusy(true)
        apiPost({ op: 'deactivate' })
          .then((state) => {
            chipBusyRef.current = false
            setChipBusy(false)
            applyResponse(state)
          })
          .catch(() => {
            chipBusyRef.current = false
            setChipBusy(false)
          })
      }

      const onChipClick = () => {
        if (activePrompt) {
          stopFromChip()
          return
        }
        togglePanel()
      }

      const activePrompt = useMemo(
        () => (prompts ?? []).find((p) => p.id === activeId) ?? null,
        [prompts, activeId],
      )
      const count = prompts == null ? null : prompts.length

      const panel =
        open &&
        h(PromptPanel, {
          ref: panelRef,
          anchor,
          mode,
          categories,
          prompts,
          activeId,
          loadError,
          onMode: setMode,
          onTogglePrompt: togglePrompt,
          onReload: reload,
          onClose: () => setOpen(false),
        })

      return h(
        'span',
        { className: 'dsh-pm-wrap' },
        h(
          'span',
          { ref: chipRef, className: 'dsh-pm-chip-anchor' },
          h(
            'button',
            {
              type: 'button',
              className: `dsh-pm-chip${activePrompt ? ' dsh-pm-chip-on' : ''}`,
              'aria-expanded': open ? 'true' : 'false',
              'aria-haspopup': 'dialog',
              'aria-pressed': activePrompt ? 'true' : 'false',
              disabled: chipBusy,
              title: activePrompt
                ? `提示词「${activePrompt.name}」运行中——点击直接停用；停用后可再点开选择别的`
                : '提示词库：点击选择一条提示词启用（启用后按该提示词处理你的输入）',
              onClick: onChipClick,
            },
            h('span', { className: 'dsh-pm-glyph', 'aria-hidden': 'true' }, h(ListGlyph)),
            activePrompt ? `提示词·${truncateName(activePrompt.name)}` : '提示词',
            activePrompt && h('span', { className: 'dsh-pm-dot', 'aria-hidden': 'true' }),
            !activePrompt && count != null && count > 0 && h('span', { className: 'dsh-pm-count', 'aria-hidden': 'true' }, String(count)),
          ),
        ),
        createPortal ? createPortal(panel, document.body) : panel,
      )
    }

    function PromptPanel({
      ref: panelRef,
      anchor,
      mode,
      categories,
      prompts,
      activeId,
      loadError,
      onMode,
      onTogglePrompt,
      onReload,
      onClose,
    }) {
      // 面板状态
      const [query, setQuery] = useState('')
      const [selCatId, setSelCatId] = useState(ALL_CATS) // 左栏选中：'__all' 或分类 id
      const [editing, setEditing] = useState(null) // null=未编辑；{id?,categoryId,name,description,content}
      const [catForm, setCatForm] = useState(null) // null=不编辑分类；{id?,name}
      const [busy, setBusy] = useState(false)
      const [actionError, setActionError] = useState(null)
      const busyRef = useRef(false)
      const nameInputRef = useRef(null)

      const catList = Array.isArray(categories) ? categories : []
      const promptList = Array.isArray(prompts) ? prompts : []

      useEffect(() => {
        if (mode === 'manage' && editing == null) {
          const fallback = selCatId !== ALL_CATS ? selCatId : catList[0]?.id
          setEditing({ id: undefined, categoryId: fallback, name: '', description: '', content: '' })
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [mode])

      const catNameOf = (id) => catList.find((c) => c.id === id)?.name ?? null

      const filtered = useMemo(() => {
        const q = query.trim().toLowerCase()
        return promptList.filter((p) => {
          if (selCatId !== ALL_CATS && p.categoryId !== selCatId) return false
          if (!q) return true
          return [p.name, p.description, p.content].some(
            (v) => typeof v === 'string' && v.toLowerCase().includes(q),
          )
        })
      }, [promptList, selCatId, query])

      const style = (() => {
        const width = 560
        const margin = 12
        if (anchor && typeof anchor.left === 'number') {
          const left = Math.min(Math.max(margin, anchor.left), Math.max(margin, window.innerWidth - width - margin))
          return { position: 'fixed', left: `${Math.round(left)}px`, bottom: `${Math.round(window.innerHeight - anchor.top + 10)}px`, width: `${width}px` }
        }
        return { position: 'fixed', left: '50%', bottom: '96px', width: `${width}px`, transform: 'translateX(-50%)' }
      })()

      const startEdit = (prompt) => {
        setActionError(null)
        // 左栏跟着提示词走：点“编辑”时切换到它所属的分类，让高亮与表单“保存到”保持一致。
        if (prompt.categoryId) setSelCatId(prompt.categoryId)
        setEditing({
          id: prompt.id,
          categoryId: prompt.categoryId,
          name: prompt.name,
          description: typeof prompt.description === 'string' ? prompt.description : '',
          content: prompt.content,
        })
        requestAnimationFrame(() => nameInputRef.current?.focus())
      }

      const save = () => {
        if (busyRef.current) return
        if (!editing || editing.name.trim() === '' || editing.content.trim() === '') {
          setActionError('名称和内容都不能为空')
          return
        }
        busyRef.current = true
        setBusy(true)
        setActionError(null)
        apiPost({ op: 'save', prompt: editing })
          .then(() => {
            busyRef.current = false
            setBusy(false)
            const fallback = selCatId !== ALL_CATS ? selCatId : catList[0]?.id
            setEditing({ id: undefined, categoryId: editing.categoryId || fallback, name: '', description: '', content: '' })
            onReload()
          })
          .catch((error) => {
            busyRef.current = false
            setBusy(false)
            setActionError(error instanceof Error ? error.message : String(error))
          })
      }

      const remove = (prompt) => {
        if (busyRef.current) return
        if (!window.confirm(`删除提示词「${prompt.name}」？`)) return
        busyRef.current = true
        setBusy(true)
        setActionError(null)
        apiPost({ op: 'delete', id: prompt.id })
          .then(() => {
            busyRef.current = false
            setBusy(false)
            if (editing && editing.id === prompt.id) {
              const fallback = selCatId !== ALL_CATS ? selCatId : catList[0]?.id
              setEditing({ id: undefined, categoryId: fallback, name: '', description: '', content: '' })
            }
            onReload()
          })
          .catch((error) => {
            busyRef.current = false
            setBusy(false)
            setActionError(error instanceof Error ? error.message : String(error))
          })
      }

      const saveCategory = () => {
        if (busyRef.current) return
        if (!catForm || catForm.name.trim() === '') {
          setActionError('分类名称不能为空')
          return
        }
        busyRef.current = true
        setBusy(true)
        setActionError(null)
        apiPost({ op: 'saveCategory', category: { id: catForm.id, name: catForm.name.trim() } })
          .then(() => {
            busyRef.current = false
            setBusy(false)
            setCatForm(null)
            onReload()
          })
          .catch((error) => {
            busyRef.current = false
            setBusy(false)
            setActionError(error instanceof Error ? error.message : String(error))
          })
      }

      const removeCategory = (category) => {
        if (busyRef.current) return
        if (!window.confirm(`删除分类「${category.name}」？`)) return
        busyRef.current = true
        setBusy(true)
        setActionError(null)
        apiPost({ op: 'deleteCategory', id: category.id })
          .then(() => {
            busyRef.current = false
            setBusy(false)
            if (selCatId === category.id) setSelCatId(ALL_CATS)
            // 编辑表单若正指向被删的分类，保存目标跟着落回默认分类（host 端会把该分类下提示词移回 default）。
            if (editing != null && editing.categoryId === category.id) {
              setEditing({ ...editing, categoryId: 'default' })
            }
            setCatForm(null)
            onReload()
          })
          .catch((error) => {
            busyRef.current = false
            setBusy(false)
            setActionError(error instanceof Error ? error.message : String(error))
          })
      }

      const activePrompt = promptList.find((p) => p.id === activeId) ?? null

      // ---- 左栏：分类列表（管理模式可增删改）----
      const catRows = () => {
        if (loadError != null && catList.length === 0 && promptList.length === 0) {
          return h('div', { className: 'dsh-pm-empty' }, '读取失败')
        }
        const countOf = (id) => promptList.filter((p) => p.categoryId === id).length
        const rows = [
          h(
            'button',
            {
              key: ALL_CATS,
              type: 'button',
              className: `dsh-pm-cat${selCatId === ALL_CATS ? ' dsh-pm-cat-on' : ''}`,
              onClick: () => setSelCatId(ALL_CATS),
            },
            h('span', { className: 'dsh-pm-cat-name' }, '全部'),
            h('span', { className: 'dsh-pm-cat-count' }, String(promptList.length)),
          ),
        ]
        for (const category of catList) {
          const hasPrompts = countOf(category.id) > 0
          rows.push(
            h(
              'div',
              { key: category.id, className: `dsh-pm-catrow${selCatId === category.id ? ' dsh-pm-catrow-on' : ''}` },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-pm-cat',
                  title: category.name,
                  onClick: () => {
                    setSelCatId(category.id)
                    // 管理模式下编辑表单跟着走：选中哪个分类，表单里的提示词就保存/移动到哪个分类。
                    if (editing != null && editing.categoryId !== category.id) {
                      setEditing({ ...editing, categoryId: category.id })
                    }
                  },
                },
                h('span', { className: 'dsh-pm-cat-name' }, category.name),
                h('span', { className: 'dsh-pm-cat-count' }, String(countOf(category.id))),
              ),
              mode === 'manage' &&
                h(
                  'span',
                  { className: 'dsh-pm-cat-ops' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-pm-cat-op',
                    'aria-label': `重命名「${category.name}」`,
                    title: '重命名',
                    disabled: busy,
                    onClick: () => setCatForm({ id: category.id, name: category.name }),
                  }, '✎'),
                  h('button', {
                    type: 'button',
                    className: 'dsh-pm-cat-op dsh-pm-cat-op-danger',
                    'aria-label': `删除「${category.name}」`,
                    title: category.id === 'default'
                      ? '默认分类不能删除'
                      : hasPrompts
                        ? `不能删除：该分类下还有 ${countOf(category.id)} 条提示词，先移走或删除`
                        : '删除分类（仅限空分类）',
                    disabled: busy || hasPrompts || category.id === 'default',
                    onClick: () => removeCategory(category),
                  }, '🗑'),
                ),
            ),
          )
        }
        return rows
      }

      const catColumn = h(
        'div',
        { className: 'dsh-pm-cats' },
        h('div', { className: 'dsh-pm-cats-head' }, '分类'),
        ...catRows(),
        mode === 'manage' &&
          h(
            'div',
            { className: 'dsh-pm-cat-foot' },
            catForm == null
              ? h('button', {
                  type: 'button',
                  className: 'dsh-pm-newcat',
                  disabled: busy,
                  onClick: () => setCatForm({ id: undefined, name: '' }),
                }, '＋ 新分类')
              : h('div', { className: 'dsh-pm-catform' },
                  h('input', {
                    type: 'text',
                    className: 'dsh-pm-input dsh-pm-catform-input',
                    placeholder: '分类名称',
                    value: catForm.name,
                    maxLength: 120,
                    autoFocus: true,
                    onChange: (event) => setCatForm({ ...catForm, name: event.target.value }),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') saveCategory()
                      if (event.key === 'Escape') setCatForm(null)
                    },
                  }),
                  h(
                    'div',
                    { className: 'dsh-pm-catform-actions' },
                    h('button', { type: 'button', className: 'dsh-pm-primarybtn dsh-pm-catform-save', disabled: busy, onClick: saveCategory }, busy ? '…' : '保存'),
                    h('button', { type: 'button', className: 'dsh-pm-minibtn', disabled: busy, onClick: () => setCatForm(null) }, '取消'),
                  ),
                ),
          ),
      )

      // ---- 右栏：提示词列表 ----
      const listBody = () => {
        if (loadError != null && promptList.length === 0 && catList.length === 0) {
          return h('div', { className: 'dsh-pm-empty' }, `读取失败：${loadError}`, h('div', null, h('button', { type: 'button', className: 'dsh-pm-linkbtn', onClick: onReload }, '重试')))
        }
        if (promptList.length === 0) {
          return h('div', { className: 'dsh-pm-empty' }, '还没有提示词。切到“管理”新建一条。')
        }
        if (filtered.length === 0) {
          return h('div', { className: 'dsh-pm-empty' }, selCatId === ALL_CATS && query ? '没有匹配的提示词。' : '这个分类下还没有提示词。')
        }
        return h(
          'ul',
          { className: 'dsh-pm-list', role: 'listbox' },
          filtered.map((p) => {
            const isActive = p.id === activeId
            const catBadge = selCatId === ALL_CATS && catNameOf(p.categoryId)
            return h(
              'li',
              { key: p.id, className: isActive ? 'dsh-pm-item dsh-pm-item-on' : 'dsh-pm-item' },
              mode === 'pick'
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-pm-pick',
                      title: isActive ? `停用「${p.name}」` : `启用「${p.name}」`,
                      'aria-pressed': isActive ? 'true' : 'false',
                      onClick: () => onTogglePrompt(p, busyRef, setBusy, setActionError),
                    },
                    h(
                      'div',
                      { className: 'dsh-pm-item-line' },
                      h('span', { className: 'dsh-pm-item-name' }, p.name),
                      catBadge != null && h('span', { className: 'dsh-pm-badge' }, catBadge),
                      h(
                        'span',
                        { className: `dsh-pm-badge${isActive ? ' dsh-pm-badge-on' : ''}` },
                        isActive ? '运行中·点击停用' : '点击启用',
                      ),
                    ),
                    p.description
                      ? h('div', { className: 'dsh-pm-item-desc' }, p.description)
                      : h('div', { className: 'dsh-pm-item-desc dsh-pm-item-desc-faint' }, previewOf(p.content)),
                  )
                : h(
                    'div',
                    { className: 'dsh-pm-row' },
                    h(
                      'div',
                      { className: 'dsh-pm-row-text' },
                      h('div', { className: 'dsh-pm-item-name' }, p.name, isActive ? h('span', { className: 'dsh-pm-badge dsh-pm-badge-on' }, '运行中') : null),
                      p.description ? h('div', { className: 'dsh-pm-item-desc' }, p.description) : null,
                    ),
                    h(
                      'div',
                      { className: 'dsh-pm-row-actions' },
                      h('button', { type: 'button', className: 'dsh-pm-minibtn dsh-pm-iconbtn', disabled: busy, title: '编辑', 'aria-label': '编辑', onClick: () => startEdit(p) }, '✎'),
                      h('button', { type: 'button', className: 'dsh-pm-minibtn dsh-pm-iconbtn dsh-pm-minibtn-danger', disabled: busy, title: '删除', 'aria-label': '删除', onClick: () => remove(p) }, '🗑'),
                    ),
                  ),
            )
          }),
        )
      }

      return h(
        'div',
        {
          ref: panelRef,
          className: 'dsh-pm-panel',
          style,
          role: 'dialog',
          'aria-label': '提示词库',
        },
        h(
          'div',
          { className: 'dsh-pm-head' },
          mode === 'pick'
            ? h('input', {
                type: 'search',
                className: 'dsh-pm-search',
                placeholder: '搜索提示词…',
                value: query,
                autoFocus: true,
                onChange: (event) => setQuery(event.target.value),
              })
            : h('div', { className: 'dsh-pm-mode-tabs' }, '管理提示词'),
          h(
            'div',
            { className: 'dsh-pm-head-actions' },
            mode === 'pick'
              ? h('button', { type: 'button', className: 'dsh-pm-minibtn', onClick: () => onMode('manage') }, '管理')
              : h('button', { type: 'button', className: 'dsh-pm-minibtn', onClick: () => onMode('pick') }, '选词'),
            h('button', { type: 'button', className: 'dsh-pm-minibtn', 'aria-label': '关闭', onClick: onClose }, '✕'),
          ),
        ),
        activePrompt &&
          mode === 'pick' &&
          h(
            'div',
            { className: 'dsh-pm-active-bar' },
            h('span', { className: 'dsh-pm-active-text' }, `运行中：「${activePrompt.name}」，你的输入按它处理`),
            h('button', {
              type: 'button',
              className: 'dsh-pm-stopbtn',
              disabled: busy,
              onClick: () => onTogglePrompt(activePrompt, busyRef, setBusy, setActionError),
            }, '停用'),
          ),
        actionError != null && h('div', { className: 'dsh-pm-error dsh-pm-error-bar', role: 'alert' }, actionError),
        h(
          'div',
          { className: 'dsh-pm-cols' },
          catColumn,
          h(
            'div',
            { className: 'dsh-pm-main' },
            h(
              'div',
              { className: 'dsh-pm-main-head' },
              selCatId === ALL_CATS ? '全部提示词' : `分类：${catNameOf(selCatId) ?? '…'}`,
            ),
            h('div', { className: 'dsh-pm-body' }, listBody()),
            mode === 'manage' &&
              editing != null &&
              h(
                'div',
                { className: 'dsh-pm-form' },
                h(
                  'div',
                  { className: 'dsh-pm-form-title-row' },
                  h('div', { className: 'dsh-pm-form-title' }, editing.id ? '编辑提示词' : '新建提示词'),
                  h('div', { className: 'dsh-pm-form-target' }, `保存到：${catNameOf(editing.categoryId) ?? '常用'}`),
                ),
                h('input', {
                  ref: nameInputRef,
                  type: 'text',
                  className: 'dsh-pm-input',
                  placeholder: '名称（必填）',
                  value: editing.name,
                  maxLength: 120,
                  onChange: (event) => setEditing({ ...editing, name: event.target.value }),
                }),
                h('input', {
                  type: 'text',
                  className: 'dsh-pm-input',
                  placeholder: '描述（可选，列表里显示的一句话）',
                  value: editing.description,
                  maxLength: 500,
                  onChange: (event) => setEditing({ ...editing, description: event.target.value }),
                }),
                h('textarea', {
                  className: 'dsh-pm-textarea',
                  placeholder: '提示词内容（必填，启用后注入 system prompt 处理你的输入）',
                  value: editing.content,
                  maxLength: 100000,
                  rows: 6,
                  onChange: (event) => setEditing({ ...editing, content: event.target.value }),
                }),
                h(
                  'div',
                  { className: 'dsh-pm-form-actions' },
                  h('button', { type: 'button', className: 'dsh-pm-primarybtn', disabled: busy, onClick: save }, busy ? '…' : '保存'),
                  editing.id != null &&
                    h('button', {
                      type: 'button',
                      className: 'dsh-pm-minibtn',
                      onClick: () => {
                        const fallback = selCatId !== ALL_CATS ? selCatId : catList[0]?.id
                        setEditing({ id: undefined, categoryId: fallback, name: '', description: '', content: '' })
                      },
                      title: '清空表单，新建一条提示词',
                    }, '＋'),
                ),
              ),
          ),
        ),
        mode === 'pick' &&
          h('div', { className: 'dsh-pm-foot' }, '点击提示词启用（再点停用）：启用后输入框照常输入，每条消息按该提示词处理。'),
      )
    }

    function previewOf(content) {
      const line = String(content).split('\n').find((l) => l.trim() !== '') ?? ''
      const text = line.trim()
      return text.length > 40 ? `${text.slice(0, 40)}…` : text
    }

    function ensureStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = [
        '.dsh-pm-wrap{display:inline-flex;align-items:center;}',
        '.dsh-pm-chip-anchor{display:inline-flex;}',
        '.dsh-pm-chip{display:inline-flex;align-items:center;gap:4px;height:28px;min-width:34px;padding:0 8px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:inherit;font-size:13px;font-weight:500;line-height:20px;cursor:pointer;}',
        '.dsh-pm-chip:hover{background:var(--dsw-alias-state-layer-hover,rgba(127,127,127,0.14));}',
        '.dsh-pm-chip:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#3377ff));outline-offset:2px;}',
        '.dsh-pm-chip-on{color:var(--dsw-alias-state-business-primary,#3377ff);background:var(--dsw-alias-state-business-tertiary,rgba(51,119,255,0.12));}',
        '.dsh-pm-chip-on:hover{background:var(--dsw-alias-state-business-tertiary,rgba(51,119,255,0.2));}',
        '.dsh-pm-chip:disabled{opacity:0.6;cursor:default;}',
        '.dsh-pm-dot{width:6px;height:6px;border-radius:3px;background:var(--dsw-alias-state-business-primary,#3377ff);flex:0 0 auto;}',
        '.dsh-pm-glyph{display:inline-flex;flex:0 0 auto;width:14px;height:14px;color:currentColor;}',
        '.dsh-pm-count{min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--dsw-alias-state-business-tertiary,rgba(51,119,255,0.12));color:var(--dsw-alias-state-business-primary,#3377ff);font-size:11px;line-height:16px;text-align:center;font-weight:600;}',
        '.dsh-pm-panel{z-index:9000;display:flex;flex-direction:column;max-height:min(520px,74vh);border:1px solid rgba(127,127,127,0.35);border-radius:10px;background:#fff;color:#333;box-shadow:0 8px 28px rgba(0,0,0,0.22);font-size:13px;overflow:hidden;}',
        '@media (prefers-color-scheme: dark){.dsh-pm-panel{background:#232428;color:#e4e4e7;border-color:rgba(127,127,127,0.3);}}',
        '.dsh-pm-head{display:flex;align-items:center;gap:8px;padding:8px;border-bottom:1px solid rgba(127,127,127,0.25);}',
        '.dsh-pm-search{flex:1;min-width:0;height:28px;padding:0 8px;border:1px solid rgba(127,127,127,0.4);border-radius:6px;background:transparent;color:inherit;font-size:13px;}',
        '.dsh-pm-search:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#3377ff);}',
        '.dsh-pm-head-actions{display:flex;gap:4px;}',
        '.dsh-pm-mode-tabs{flex:1;font-weight:600;}',
        '.dsh-pm-active-bar{display:flex;align-items:center;gap:8px;padding:6px 10px;background:var(--dsw-alias-state-business-tertiary,rgba(51,119,255,0.12));color:var(--dsw-alias-state-business-primary,#3377ff);font-size:12px;}',
        '.dsh-pm-active-text{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
        '.dsh-pm-stopbtn{flex:0 0 auto;height:20px;padding:0 8px;border:none;border-radius:5px;background:var(--dsw-alias-state-business-primary,#3377ff);color:#fff;font-size:11px;line-height:14px;cursor:pointer;}',
        '.dsh-pm-stopbtn:hover:not(:disabled){filter:brightness(1.08);}',
        '.dsh-pm-stopbtn:disabled{opacity:0.6;cursor:default;}',
        '.dsh-pm-error-bar{padding:6px 10px;border-bottom:1px solid rgba(127,127,127,0.25);}',
        '.dsh-pm-cols{display:flex;flex:1;min-height:0;}',
        '.dsh-pm-cats{flex:0 0 170px;display:flex;flex-direction:column;min-height:0;border-right:1px solid rgba(127,127,127,0.25);overflow-y:auto;padding:4px 0;}',
        '.dsh-pm-cats-head{padding:2px 10px 6px;font-size:11px;font-weight:600;color:rgba(127,127,127,1);opacity:0.75;}',
        '.dsh-pm-catrow{display:flex;align-items:center;height:32px;box-sizing:border-box;flex:0 0 auto;}',
        '.dsh-pm-catrow-on .dsh-pm-cat{background:var(--dsw-alias-state-layer-selected,rgba(51,119,255,0.12));}',
        '.dsh-pm-cat-on{background:var(--dsw-alias-state-layer-selected,rgba(51,119,255,0.12));}',
        '.dsh-pm-cat{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;height:32px;box-sizing:border-box;padding:0 10px;border:none;background:transparent;color:inherit;font-size:12px;line-height:18px;cursor:pointer;text-align:left;}',
        '.dsh-pm-cat:hover{background:var(--dsw-alias-state-layer-hover,rgba(127,127,127,0.14));}',
        '.dsh-pm-cat-name{flex:0 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
        '.dsh-pm-cats>.dsh-pm-cat{flex:0 0 auto;width:100%;}',
        '.dsh-pm-cat-count{flex:0 0 auto;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:rgba(127,127,127,0.14);font-size:10px;line-height:16px;text-align:center;opacity:0.8;}',
        '.dsh-pm-cat-ops{flex:0 0 auto;display:inline-flex;gap:2px;padding-left:2px;}',
        '.dsh-pm-cat-op{width:18px;height:18px;padding:0;border:none;border-radius:50%;background:rgba(127,127,127,0.14);color:inherit;font-size:10px;line-height:1;cursor:pointer;opacity:0.85;}',
        '.dsh-pm-cat-op:hover:not(:disabled){background:rgba(127,127,127,0.24);opacity:1;}',
        '.dsh-pm-cat-op-danger:hover:not(:disabled){color:var(--dsw-alias-state-error-primary,#e5484d);}',
        '.dsh-pm-cat-op:disabled{opacity:0.4;cursor:default;}',
        '.dsh-pm-cat-foot{margin-top:auto;padding:6px 8px;border-top:1px solid rgba(127,127,127,0.18);}',
        '.dsh-pm-newcat{width:100%;height:24px;padding:0 8px;border:1px dashed rgba(127,127,127,0.5);border-radius:6px;background:transparent;color:inherit;font-size:11px;cursor:pointer;}',
        '.dsh-pm-newcat:hover:not(:disabled){border-color:var(--dsw-alias-state-business-primary,#3377ff);color:var(--dsw-alias-state-business-primary,#3377ff);}',
        '.dsh-pm-newcat:disabled{opacity:0.5;cursor:default;}',
        '.dsh-pm-catform{display:flex;flex-direction:column;gap:4px;}',
        '.dsh-pm-catform-input{height:26px;font-size:12px;}',
        '.dsh-pm-catform-actions{display:flex;gap:4px;}',
        '.dsh-pm-catform-save{height:24px;padding:0 10px;font-size:12px;}',
        '.dsh-pm-main{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;}',
        '.dsh-pm-main-head{flex:0 0 auto;padding:6px 10px;font-size:11px;font-weight:600;color:rgba(127,127,127,1);opacity:0.75;border-bottom:1px solid rgba(127,127,127,0.18);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
        '.dsh-pm-body{flex:1;min-height:80px;overflow-y:auto;padding:4px;}',
        '.dsh-pm-list{list-style:none;margin:0;padding:0;}',
        '.dsh-pm-item{margin:2px 0;}',
        '.dsh-pm-pick{display:block;width:100%;text-align:left;padding:7px 8px;border:none;border-radius:6px;background:transparent;color:inherit;cursor:pointer;}',
        '.dsh-pm-pick:hover{background:var(--dsw-alias-state-layer-hover,rgba(127,127,127,0.14));}',
        '.dsh-pm-item-on .dsh-pm-pick{background:var(--dsw-alias-state-business-tertiary,rgba(51,119,255,0.1));}',
        '.dsh-pm-item-line{display:flex;align-items:center;gap:8px;}',
        '.dsh-pm-item-name{font-weight:600;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
        '.dsh-pm-badge{flex:0 0 auto;font-size:11px;line-height:16px;padding:0 6px;border-radius:4px;background:rgba(127,127,127,0.14);color:inherit;opacity:0.75;font-weight:400;}',
        '.dsh-pm-badge-on{background:var(--dsw-alias-state-business-primary,#3377ff);color:#fff;opacity:1;}',
        '.dsh-pm-item-desc{font-size:12px;line-height:16px;color:rgba(127,127,127,1);opacity:0.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:360px;}',
        '.dsh-pm-item-desc-faint{opacity:0.6;}',
        '.dsh-pm-row{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;}',
        '.dsh-pm-row:hover{background:var(--dsw-alias-state-layer-hover,rgba(127,127,127,0.14));}',
        '.dsh-pm-row-text{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:2px;}',
        '.dsh-pm-row-actions{display:flex;gap:4px;flex:0 0 auto;}',
        '.dsh-pm-minibtn{height:22px;padding:0 7px;border:none;border-radius:5px;background:rgba(127,127,127,0.14);color:inherit;font-size:11px;line-height:14px;cursor:pointer;}',
        '.dsh-pm-minibtn:hover:not(:disabled){background:rgba(127,127,127,0.24);}',
        '.dsh-pm-minibtn:disabled{opacity:0.5;cursor:default;}',
        '.dsh-pm-minibtn-danger{color:var(--dsw-alias-state-error-primary,#e5484d);}',
        '.dsh-pm-iconbtn{width:22px;height:22px;padding:0;border-radius:50%;background:rgba(127,127,127,0.16);font-size:11px;line-height:1;}',
        '.dsh-pm-linkbtn{border:none;background:none;color:var(--dsw-alias-state-business-primary,#3377ff);cursor:pointer;font-size:12px;padding:0;}',
        '.dsh-pm-empty{padding:18px 12px;text-align:center;color:rgba(127,127,127,1);opacity:0.85;line-height:22px;}',
        '.dsh-pm-form{border-top:1px solid rgba(127,127,127,0.25);padding:8px;display:flex;flex-direction:column;gap:6px;}',
        '.dsh-pm-form-title-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;}',
        '.dsh-pm-form-title{font-weight:600;}',
        '.dsh-pm-form-target{font-size:12px;font-weight:400;color:var(--dsw-alias-state-business-primary,#3377ff);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
        '.dsh-pm-input{height:28px;padding:0 8px;border:1px solid rgba(127,127,127,0.4);border-radius:6px;background:transparent;color:inherit;font-size:13px;}',
        '.dsh-pm-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#3377ff);}',
        '.dsh-pm-select{font-family:inherit;}',
        '.dsh-pm-textarea{padding:6px 8px;border:1px solid rgba(127,127,127,0.4);border-radius:6px;background:transparent;color:inherit;font-size:13px;line-height:20px;resize:vertical;min-height:96px;max-height:200px;font-family:inherit;}',
        '.dsh-pm-textarea:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#3377ff);}',
        '.dsh-pm-form-actions{display:flex;gap:8px;}',
        '.dsh-pm-primarybtn{height:26px;padding:0 12px;border:none;border-radius:6px;background:var(--dsw-alias-state-business-primary,#3377ff);color:#fff;font-size:12px;cursor:pointer;}',
        '.dsh-pm-primarybtn:hover:not(:disabled){filter:brightness(1.08);}',
        '.dsh-pm-primarybtn:disabled{opacity:0.6;cursor:default;}',
        '.dsh-pm-error{color:var(--dsw-alias-state-error-primary,#e5484d);font-size:12px;line-height:18px;}',
        '.dsh-pm-foot{padding:6px 10px;border-top:1px solid rgba(127,127,127,0.25);font-size:12px;color:rgba(127,127,127,1);opacity:0.85;}',
      ].join('\n')
      document.head.appendChild(style)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ensureStyle()
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'dsh-prompt-manager',
              order: 30,
            },
            PromptChip,
          ),
        )
      },
    }
  },
})
