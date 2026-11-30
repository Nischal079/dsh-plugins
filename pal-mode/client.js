/**
 * PAL Mode — Client half.
 *
 * Renders a compact `PAL Mode: ON/OFF` switch in the composer tool row and an
 * inspector panel for the session's plan, runs, execution logs, and verification
 * report. Mode and runs live on the Host; this half reads them over same-origin
 * `api/pal-mode/*` routes and writes only the mode.
 */
window.__ModuleLoader__.load({
  id: '@local/pal-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    let createPortal = null
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      createPortal = null
    }

    const NS = 'pal-mode'
    // Relative on purpose: the Web shell resolves against its http origin, while
    // the Desktop `dsh-app://` page proxies `api/…` to the local Host server.
    const ENDPOINT = 'api/pal-mode'

    const EN = {
      label: 'PAL Mode',
      switchLabel: 'PAL Mode: {mode}',
      titleOn: 'PAL Mode is on. Click to turn off program-aided reasoning.',
      titleOff: 'PAL Mode is off. Click to enable sandboxed Python execution with Host-decoded cross-checking.',
      on: 'ON',
      off: 'OFF',
      inspect: 'Inspect PAL runs',
      panelTitle: 'PAL mode',
      close: 'Close',
      saving: 'Saving…',
      loadError: 'Could not load PAL state',
      saveError: 'Could not change PAL mode',
      noRuns: 'No PAL runs yet.',
      emptyHint: 'Turn PAL on and ask a computational question. The plan, programs, execution logs, and verification checks appear here.',
      capabilityUnknown: 'Checking the Python runtime…',
      capabilityUnavailable: 'Execution unavailable',
      capabilityPython: 'Python {version}',
      capabilityStdlib: 'standard library',
      capabilityLibraries: '{count} libraries',
      planTitle: 'Current plan',
      honestyNote: 'Cross-checked means a separate program and Host-decoded checks agree; it is not proof of correctness or of the premises.',
      observable: 'Observable',
      units: 'Units',
      complexity: 'Complexity',
      limitCase: 'Limit case',
      dataProvenance: 'Data provenance',
      properties: 'Verification properties',
      requestedLimits: 'Requested limits',
      revision: 'Plan revision',
      rationale: 'Rationale',
      crossModel: 'Second-model audit',
      concerns: 'Concerns',
      misinterpretations: 'Possible misinterpretations',
      failureKind: 'Failure kind',
      legacyPlan: 'Legacy plan (old rules)',
      pinned: 'Pinned',
      task: 'Task',
      approach: 'Approach',
      constraints: 'Constraints',
      expected: 'Expected output',
      verificationStrategy: 'Verification strategy',
      attempts: 'Attempts',
      budget: '{used} of {max} attempts used',
      attempt: 'Attempt {n}',
      runStatus: 'Status',
      duration: 'Duration',
      program: 'Program',
      verificationProgram: 'Verification program',
      execution: 'Execution',
      exitCode: 'Exit code',
      timedOut: 'timed out',
      denied: 'sandbox denied',
      sandbox: 'Sandbox',
      stdout: 'stdout',
      stderr: 'stderr',
      result: 'Result JSON',
      verification: 'Cross-check',
      checks: 'Checks',
      summary: 'Summary',
      answerAgreement: 'Answer agreement',
      match: 'answers match',
      mismatch: 'answers differ',
      notCompared: 'not compared',
      artifacts: 'Artifacts',
      artifactDirectory: 'Run directory',
      noArtifacts: 'No artifacts',
      reason: 'Reason',
      next: 'Next',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed',
      loading: 'Loading…',
      runLoadError: 'Could not load this run',
      openInChat: 'The same report is in the PAL tool row in the conversation.',
      unsupported: 'This panel needs the local Harness page.',
      runs: 'Runs',
      'phase.off': 'Off',
      'phase.idle': 'Ready',
      'phase.analyzing': 'Analyzing task',
      'phase.planned': 'Generating code',
      'phase.executing': 'Executing',
      'phase.verifying': 'Verifying',
      'phase.cross_verifying': 'Cross-auditing',
      'phase.debugging': 'Debugging',
      'phase.completed': 'Completed',
      'phase.verification_failed': 'Not cross-checked',
      'phase.unavailable': 'Unavailable',
      'run.verified': 'Legacy result (old rules)',
      'run.execution_failed': 'Execution failed',
      'run.verification_failed': 'Not cross-checked',
      'run.executed_unverified': 'Executed, unverified',
      'run.timeout': 'Timed out',
      'run.denied': 'Denied',
      'run.aborted': 'Cancelled',
      'run.sandbox_unavailable': 'Sandbox unavailable',
      'run.runtime_unavailable': 'Runtime unavailable',
      'run.protocol_verified': 'Cross-checked',
      'run.cross_verified': 'Cross-verified',
      'run.unverified': 'Unverified',
      'run.preflight_failed': 'Preflight failed',
      'run.contract_failed': 'Contract failed',
      'run.sandbox_denied': 'Sandbox denied',
      'run.check_failed': 'Check failed',
      'run.answer_mismatch': 'Answer mismatch',
      'run.budget_exhausted': 'Budget exhausted',
      'run.plan_required': 'Plan required',
      'run.plan_revision_limit': 'Plan revision limit',
      'run.cross_model_disagrees': 'Second model disagrees',
      'run.legacy': 'Legacy result (old rules)',
      'run.no_compute': 'No computation',
    }

    const ZH = {
      label: 'PAL 模式',
      switchLabel: 'PAL 模式：{mode}',
      titleOn: 'PAL 模式已开启。点击关闭程序辅助推理。',
      titleOff: 'PAL 模式已关闭。点击启用受限 Python 执行与宿主解码的交叉检查。',
      on: '开',
      off: '关',
      inspect: '查看 PAL 运行',
      panelTitle: 'PAL 模式',
      close: '关闭',
      saving: '保存中…',
      loadError: '无法读取 PAL 状态',
      saveError: '无法切换 PAL 模式',
      noRuns: '还没有 PAL 运行。',
      emptyHint: '开启 PAL 后提出需要计算的问题。计划、程序、执行日志和验证结果会显示在这里。',
      capabilityUnknown: '正在检测 Python 运行时…',
      capabilityUnavailable: '执行环境不可用',
      capabilityPython: 'Python {version}',
      capabilityStdlib: '标准库',
      capabilityLibraries: '{count} 个库',
      planTitle: '当前计划',
      honestyNote: '“已交叉检查”表示另一程序与宿主解码的检查一致，并不证明答案或前提正确。',
      observable: '观测量',
      units: '单位',
      complexity: '复杂度',
      limitCase: '极限情形',
      dataProvenance: '数据来源',
      properties: '验证属性',
      requestedLimits: '请求限制',
      revision: '计划修订',
      rationale: '理由',
      crossModel: '第二模型审计',
      concerns: '疑虑',
      misinterpretations: '可能的误解',
      failureKind: '失败类型',
      legacyPlan: '旧规则计划',
      pinned: '已固定保留',
      task: '任务',
      approach: '方法',
      constraints: '约束',
      expected: '预期输出',
      verificationStrategy: '验证策略',
      attempts: '尝试',
      budget: '已用 {used} / {max} 次',
      attempt: '第 {n} 次尝试',
      runStatus: '状态',
      duration: '耗时',
      program: '程序',
      verificationProgram: '验证程序',
      execution: '执行',
      exitCode: '退出码',
      timedOut: '超时',
      denied: '沙箱拒绝',
      sandbox: '沙箱',
      stdout: '标准输出',
      stderr: '标准错误',
      result: '结果 JSON',
      verification: '交叉检查',
      checks: '检查项',
      summary: '摘要',
      answerAgreement: '答案一致性',
      match: '答案一致',
      mismatch: '答案不一致',
      notCompared: '未比较',
      artifacts: '产物',
      artifactDirectory: '运行目录',
      noArtifacts: '没有产物',
      reason: '原因',
      next: '下一步',
      copy: '复制',
      copied: '已复制',
      copyFailed: '复制失败',
      loading: '加载中…',
      runLoadError: '无法加载这次运行',
      openInChat: '同样的报告也显示在对话中的 PAL 工具行里。',
      unsupported: '此面板需要通过本机 Harness 页面访问。',
      runs: '记录',
      'phase.off': '关闭',
      'phase.idle': '就绪',
      'phase.analyzing': '分析任务',
      'phase.planned': '生成代码',
      'phase.executing': '执行中',
      'phase.verifying': '验证中',
      'phase.cross_verifying': '第二模型审计中',
      'phase.debugging': '调试中',
      'phase.completed': '已完成',
      'phase.verification_failed': '未交叉检查',
      'phase.unavailable': '不可用',
      'run.verified': '旧规则结果',
      'run.execution_failed': '执行失败',
      'run.verification_failed': '未交叉检查',
      'run.executed_unverified': '已执行，未验证',
      'run.timeout': '超时',
      'run.denied': '被拒绝',
      'run.aborted': '已取消',
      'run.sandbox_unavailable': '沙箱不可用',
      'run.runtime_unavailable': '运行时不可用',
      'run.protocol_verified': '已交叉检查',
      'run.cross_verified': '已交叉验证',
      'run.unverified': '未交叉检查',
      'run.preflight_failed': '预检失败',
      'run.contract_failed': '契约失败',
      'run.sandbox_denied': '沙箱拒绝',
      'run.check_failed': '检查失败',
      'run.answer_mismatch': '答案不一致',
      'run.budget_exhausted': '预算耗尽',
      'run.plan_required': '需要计划',
      'run.plan_revision_limit': '计划修订上限',
      'run.cross_model_disagrees': '第二模型不同意',
      'run.legacy': '旧规则结果',
      'run.no_compute': '无需计算',
    }

    const CSS = [
      '.pal-wrap{display:inline-flex;align-items:center;gap:2px;position:relative}',
      '.pal-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 22%,Canvas));background:transparent;color:var(--dsw-alias-label-secondary,color-mix(in srgb,CanvasText 70%,Canvas));font:inherit;font-size:12px;line-height:1;cursor:pointer;min-width:0}',
      '.pal-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,color-mix(in srgb,CanvasText 7%,Canvas))}',
      '.pal-btn:disabled{cursor:default;opacity:.7}',
      '.pal-btn[data-mode="on"]{color:var(--dsw-alias-label-primary,CanvasText);border-color:var(--dsw-alias-border-l2,color-mix(in srgb,CanvasText 40%,Canvas))}',
      '.pal-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-idle-primary,#8a8a8a);flex:none}',
      '.pal-dot[data-phase="analyzing"],.pal-dot[data-phase="planned"],.pal-dot[data-phase="executing"],.pal-dot[data-phase="verifying"]{background:var(--dsw-alias-state-warn-primary,#d29922);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d29922) 18%,transparent)}',
      '.pal-dot[data-phase="debugging"]{background:var(--dsw-alias-state-warn-primary,#d29922)}',
      '.pal-dot[data-phase="completed"]{background:var(--dsw-alias-state-success-primary,#2ea043)}',
      '.pal-dot[data-phase="verification_failed"],.pal-dot[data-phase="unavailable"]{background:var(--dsw-alias-state-error-primary,#d1242f)}',
      '.pal-name{font-weight:600;letter-spacing:.02em}',
      '.pal-state{opacity:.72}',
      '.pal-stage{opacity:.78;max-width:148px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.pal-more{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary,color-mix(in srgb,CanvasText 65%,Canvas));cursor:pointer;font:inherit;font-size:11.5px;line-height:1}',
      '.pal-more:hover{background:var(--dsw-alias-bg-layer-2,color-mix(in srgb,CanvasText 7%,Canvas));color:var(--dsw-alias-label-primary,CanvasText)}',
      '.pal-more-label{opacity:.9}',
      '.pal-panel{position:fixed;z-index:2147483000;width:min(580px,calc(100vw - 20px));max-height:min(72vh,680px);display:flex;flex-direction:column;border-radius:12px;border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 22%,Canvas));background:var(--dsw-alias-bg-overlay,Canvas);box-shadow:0 14px 44px rgba(0,0,0,.24);color:var(--dsw-alias-label-primary,CanvasText);font-size:13px;overflow:hidden}',
      '.pal-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 18%,Canvas))}',
      '.pal-head-title{font-weight:600;font-size:13px}',
      '.pal-head-state{font-size:12px;padding:1px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 22%,Canvas));opacity:.9}',
      '.pal-head-spacer{flex:1}',
      '.pal-close{width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,color-mix(in srgb,CanvasText 65%,Canvas));cursor:pointer;font-size:16px;line-height:1}',
      '.pal-close:hover{background:var(--dsw-alias-bg-layer-2,color-mix(in srgb,CanvasText 7%,Canvas));color:var(--dsw-alias-label-primary,CanvasText)}',
      '.pal-body{overflow:auto;padding:12px;display:flex;flex-direction:column;gap:12px}',
      '.pal-note{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,color-mix(in srgb,CanvasText 70%,Canvas))}',
      '.pal-warn{font-size:12px;line-height:1.5;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d29922) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d29922) 10%,transparent);color:var(--dsw-alias-label-primary,CanvasText)}',
      '.pal-card{border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 20%,Canvas));border-radius:10px;padding:10px 11px;background:var(--dsw-alias-bg-layer-2,color-mix(in srgb,CanvasText 6%,Canvas))}',
      '.pal-card-title{font-weight:600;font-size:12px;margin-bottom:6px;display:flex;align-items:center;gap:6px}',
      '.pal-kv{display:grid;grid-template-columns:96px 1fr;gap:3px 8px;font-size:12px;line-height:1.5}',
      '.pal-kv dt{opacity:.62}',
      '.pal-kv dd{margin:0;min-width:0;overflow-wrap:anywhere}',
      '.pal-attempts{display:flex;flex-direction:column;gap:8px}',
      '.pal-attempt{border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 20%,Canvas));border-radius:10px;overflow:hidden}',
      '.pal-attempt-head{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;text-align:left;cursor:pointer}',
      '.pal-attempt-head:hover{background:var(--dsw-alias-bg-layer-2,color-mix(in srgb,CanvasText 7%,Canvas))}',
      '.pal-attempt-title{font-weight:600}',
      '.pal-attempt-sub{opacity:.68;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.pal-attempt-body{padding:8px 10px 10px;border-top:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 16%,Canvas));display:flex;flex-direction:column;gap:8px}',
      '.pal-section-title{font-weight:600;font-size:12px;margin:2px 0 0}',
      '.pal-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.pal-chip{font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 22%,Canvas));opacity:.9}',
      '.pal-chip[data-ok="true"]{border-color:var(--dsw-alias-state-success-primary,#2ea043);color:var(--dsw-alias-state-success-primary,#2ea043)}',
      '.pal-chip[data-ok="false"]{border-color:var(--dsw-alias-state-error-primary,#d1242f);color:var(--dsw-alias-state-error-primary,#d1242f)}',
      '.pal-pre{margin:0;max-height:190px;overflow:auto;padding:8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,color-mix(in srgb,CanvasText 16%,Canvas));background:var(--dsw-alias-bg-base,Canvas);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.pal-checks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3px;font-size:12px}',
      '.pal-checks li{display:flex;gap:6px;line-height:1.45}',
      '.pal-check-mark{color:var(--dsw-alias-state-success-primary,#2ea043);flex:none}',
      '.pal-link{background:none;border:0;padding:0;color:var(--dsw-alias-brand-primary,LinkText);cursor:pointer;font:inherit;font-size:11.5px;text-decoration:underline;text-underline-offset:2px;opacity:.85}',
      '.pal-error{font-size:12px;color:var(--dsw-alias-state-error-primary,#d1242f);overflow-wrap:anywhere}',
      '.pal-empty{font-size:12px;line-height:1.6;opacity:.8}',
      '.pal-foot{font-size:11px;opacity:.6;line-height:1.5}',
    ].join('\n')

    /** @param {unknown} error */
    function messageOf(error) {
      if (error instanceof Error) return error.message
      return String(error)
    }

    /** @param {string} template @param {Record<string, string | number>} values */
    function format(template, values) {
      return template.replace(/\{(\w+)\}/gu, (match, key) => (key in values ? String(values[key]) : match))
    }

    /** @param {number} ms */
    function duration(ms) {
      if (!Number.isFinite(ms) || ms < 0) return '—'
      if (ms < 1000) return `${Math.round(ms)} ms`
      if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
      const minutes = Math.floor(ms / 60000)
      const seconds = Math.round((ms % 60000) / 1000)
      return `${minutes}m ${seconds}s`
    }

    /** @param {unknown} value */
    function timeOf(value) {
      if (!Number.isFinite(value)) return '—'
      try {
        return new Date(Number(value)).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      } catch {
        return '—'
      }
    }

    /** @param {unknown} value */
    function short(value) {
      return typeof value === 'string' ? value : ''
    }

    /** @param {string} path @param {RequestInit} [options] */
    async function fetchJson(path, options) {
      const response = await fetch(path, { cache: 'no-store', ...options })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error((data && data.error) || `HTTP ${response.status}`)
      return data
    }

    /** @param {string} sessionId */
    const modePath = (sessionId) => `${ENDPOINT}/mode?sessionId=${encodeURIComponent(sessionId)}`
    /** @param {string} sessionId */
    const statusPath = (sessionId) => `${ENDPOINT}/status?sessionId=${encodeURIComponent(sessionId)}`
    /** @param {string} sessionId @param {string} runId */
    const runPath = (sessionId, runId) =>
      `${ENDPOINT}/run?sessionId=${encodeURIComponent(sessionId)}&runId=${encodeURIComponent(runId)}`

    /**
     * @param {any} ctx
     * @param {any} t
     */
    function createControl(ctx, t) {
      function useLocaleTick() {
        const [, bump] = React.useReducer((value) => value + 1, 0)
        React.useEffect(() => ctx.locale.subscribe(bump), [])
      }

      return function PalControl(props) {
        useLocaleTick()
        const sessionId = props && props.sessionId ? String(props.sessionId) : ''
        const [mode, setMode] = React.useState('off')
        const [status, setStatus] = React.useState(null)
        const [loaded, setLoaded] = React.useState(false)
        const [saving, setSaving] = React.useState(false)
        const [error, setError] = React.useState('')
        const [open, setOpen] = React.useState(false)
        const [anchor, setAnchor] = React.useState(null)
        const [expanded, setExpanded] = React.useState('')
        const [details, setDetails] = React.useState({})
        const [copied, setCopied] = React.useState('')
        const wrapRef = React.useRef(null)
        const panelRef = React.useRef(null)
        const moreRef = React.useRef(null)
        const closeRef = React.useRef(null)
        const copyTimer = React.useRef(null)

        const phase = status && typeof status.phase === 'string' ? status.phase : mode === 'on' ? 'idle' : 'off'
        const phaseLabel = t(`phase.${phase}`) === `phase.${phase}` ? phase : t(`phase.${phase}`)
        const savedMode = mode === 'on' ? t('on') : t('off')

        React.useEffect(() => {
          if (sessionId === '') {
            setLoaded(true)
            return undefined
          }
          let alive = true
          Promise.all([fetchJson(modePath(sessionId)), fetchJson(statusPath(sessionId))])
            .then(([modeData, statusData]) => {
              if (!alive) return
              setMode(modeData && modeData.mode === 'on' ? 'on' : 'off')
              setStatus(statusData)
              setLoaded(true)
            })
            .catch((cause) => {
              if (!alive) return
              setError(messageOf(cause))
              setLoaded(true)
            })
          return () => {
            alive = false
          }
        }, [sessionId])

        React.useEffect(() => {
          if (sessionId === '') return undefined
          if (mode !== 'on' && !open) return undefined
          let alive = true
          const tick = () => {
            fetchJson(statusPath(sessionId))
              .then((data) => {
                if (!alive) return
                setStatus(data)
                if (!saving) setMode(data && data.mode === 'on' ? 'on' : 'off')
              })
              .catch(() => {
                /* a transient poll failure keeps the last known state */
              })
          }
          tick()
          const timer = setInterval(tick, 1400)
          return () => {
            alive = false
            clearInterval(timer)
          }
        }, [sessionId, mode, open, saving])

        React.useEffect(() => {
          if (!open) return undefined
          const onPointerDown = (event) => {
            const target = event.target
            if (wrapRef.current && wrapRef.current.contains(target)) return
            if (panelRef.current && panelRef.current.contains(target)) return
            setOpen(false)
          }
          const onKeyDown = (event) => {
            if (event.key === 'Escape') {
              setOpen(false)
              if (moreRef.current) moreRef.current.focus()
            }
          }
          const onMoved = (event) => {
            // Scrolling inside the inspector must not close it; scrolling the
            // page behind it should.
            if (
              event &&
              event.type === 'scroll' &&
              panelRef.current &&
              event.target &&
              typeof panelRef.current.contains === 'function' &&
              panelRef.current.contains(event.target)
            ) {
              return
            }
            setOpen(false)
          }
          document.addEventListener('mousedown', onPointerDown)
          document.addEventListener('keydown', onKeyDown)
          window.addEventListener('resize', onMoved)
          window.addEventListener('scroll', onMoved, true)
          if (closeRef.current) {
            try {
              closeRef.current.focus()
            } catch {
              /* focus is best effort */
            }
          }
          return () => {
            document.removeEventListener('mousedown', onPointerDown)
            document.removeEventListener('keydown', onKeyDown)
            window.removeEventListener('resize', onMoved)
            window.removeEventListener('scroll', onMoved, true)
          }
        }, [open])

        React.useEffect(() => {
          return () => {
            if (copyTimer.current && copyTimer.current.timer) clearTimeout(copyTimer.current.timer)
          }
        }, [])

        const toggle = async () => {
          if (sessionId === '' || saving) return
          const previous = mode
          const next = mode === 'on' ? 'off' : 'on'
          setMode(next)
          setSaving(true)
          setError('')
          try {
            const applied = await fetchJson(`${ENDPOINT}/mode`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-dsh-pal': '1' },
              body: JSON.stringify({ sessionId, mode: next }),
            })
            setMode(applied && applied.mode === 'on' ? 'on' : 'off')
            fetchJson(statusPath(sessionId))
              .then((data) => setStatus(data))
              .catch(() => {})
          } catch (cause) {
            setMode(previous)
            setError(`${t('saveError')}: ${messageOf(cause)}`)
          } finally {
            setSaving(false)
          }
        }

        const loadRun = async (runId) => {
          if (details[runId]) return
          try {
            const data = await fetchJson(runPath(sessionId, runId))
            setDetails((current) => ({ ...current, [runId]: data.run }))
          } catch (cause) {
            setError(`${t('runLoadError')}: ${messageOf(cause)}`)
          }
        }

        const expandRun = (runId) => {
          if (expanded === runId) {
            setExpanded('')
            return
          }
          setExpanded(runId)
          void loadRun(runId)
        }

        const openPanel = () => {
          const wasOpen = open
          if (!wasOpen && wrapRef.current) {
            const rect = wrapRef.current.getBoundingClientRect()
            setAnchor({ left: rect.left, bottom: Math.max(8, window.innerHeight - rect.top + 8) })
          }
          setOpen(!wasOpen)
          setError('')
          if (!wasOpen) {
            const latest = status && Array.isArray(status.runs) ? status.runs[0] : null
            if (latest && latest.runId) {
              setExpanded(latest.runId)
              void loadRun(latest.runId)
            }
          }
        }

        const copy = async (value, key) => {
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(value)
            setCopied(key)
            if (copyTimer.current) {
              if (copyTimer.current.timer) clearTimeout(copyTimer.current.timer)
              copyTimer.current.timer = setTimeout(() => setCopied(''), 1600)
            }
          } catch (cause) {
            setError(`${t('copyFailed')}: ${messageOf(cause)}`)
          }
        }

        const capability = status && status.capability ? status.capability : null
        const runs = status && Array.isArray(status.runs) ? status.runs : []
        const plan = status && status.plan ? status.plan : null
        const attempt = status && status.attempt ? status.attempt : { used: 0, max: 3 }

        const capabilityLine = (() => {
          if (!capability || capability.status === 'unknown') return t('capabilityUnknown')
          if (capability.status === 'unavailable') return t('capabilityUnavailable')
          const version = short(capability.version) || '3'
          const libraries = Array.isArray(capability.libraries) ? capability.libraries : []
          return `${format(t('capabilityPython'), { version })} · ${
            libraries.length === 0 ? t('capabilityStdlib') : format(t('capabilityLibraries'), { count: libraries.length })
          }${libraries.length > 0 ? ` (${libraries.join(', ')})` : ''}`
        })()

        const panelStyle =
          anchor === null
            ? { left: 'calc(50% - 290px)', bottom: '90px' }
            : {
                left: `${Math.max(8, Math.min(anchor.left, (window.innerWidth || 1200) - 600))}px`,
                bottom: `${anchor.bottom}px`,
              }

        const panel = h(
          'div',
          {
            className: 'pal-panel',
            role: 'dialog',
            'aria-label': t('panelTitle'),
            ref: panelRef,
            style: panelStyle,
          },
          h('style', null, CSS),
          h(
            'div',
            { className: 'pal-head' },
            h('span', { className: 'pal-head-title' }, t('panelTitle')),
            h('span', { className: 'pal-head-state' }, `${savedMode} · ${phaseLabel}`),
            h('span', { className: 'pal-head-spacer' }),
            h(
              'button',
              {
                type: 'button',
                className: 'pal-close',
                ref: closeRef,
                'aria-label': t('close'),
                title: t('close'),
                onClick: () => {
                  setOpen(false)
                  if (moreRef.current) moreRef.current.focus()
                },
              },
              '×',
            ),
          ),
          h(
            'div',
            { className: 'pal-body' },
            h('div', { className: 'pal-note' }, capabilityLine),
            capability && capability.status === 'unavailable'
              ? h('div', { className: 'pal-warn' }, `${t('capabilityUnavailable')}: ${short(capability.reason) || '—'}`)
              : null,
            error !== '' ? h('div', { className: 'pal-error' }, error) : null,
            h('div', { className: 'pal-note' }, t('honestyNote')),
            plan
              ? h(
                  'div',
                  { className: 'pal-card' },
                  h('div', { className: 'pal-card-title' }, `${t('planTitle')}${plan.legacy ? ` · ${t('legacyPlan')}` : ` · ${t('revision')} ${plan.revision ?? 0}`}`),
                  plan.computationNeeded === false
                    ? h('dl', { className: 'pal-kv' },
                        h('dt', null, t('task')),
                        h('dd', null, short(plan.question) || '—'),
                        h('dt', null, t('rationale')),
                        h('dd', null, short(plan.rationale) || '—'),
                      )
                    : h(
                        'dl',
                        { className: 'pal-kv' },
                        h('dt', null, t('task')),
                        h('dd', null, short(plan.question || plan.task) || '—'),
                        h('dt', null, t('observable')),
                        h('dd', null, short(plan.observable) || '—'),
                        h('dt', null, t('units')),
                        h('dd', null, short(plan.units) || '—'),
                        h('dt', null, t('approach')),
                        h('dd', null, short(plan.algorithm || plan.approach) || '—'),
                        h('dt', null, t('complexity')),
                        h('dd', null, short(plan.complexity) || '—'),
                        h('dt', null, t('limitCase')),
                        h('dd', null, short(plan.limitCase) || '—'),
                        h('dt', null, t('dataProvenance')),
                        h('dd', null, short(plan.dataProvenance) || '—'),
                        h('dt', null, t('expected')),
                        h('dd', null, short(plan.expectedOutput) || '—'),
                        h('dt', null, t('properties')),
                        h('dd', null, Array.isArray(plan.verificationProperties) && plan.verificationProperties.length > 0 ? plan.verificationProperties.map((item) => `${item.name} [${item.kind}]`).join('; ') : '—'),
                        plan.requestedLimits ? h('dt', null, t('requestedLimits')) : null,
                        plan.requestedLimits ? h('dd', null, `${plan.requestedLimits.timeoutMs} ms, ${plan.requestedLimits.memoryMb} MB`) : null,
                        plan.constraints && plan.constraints.length > 0 ? h('dt', null, t('constraints')) : null,
                        plan.constraints && plan.constraints.length > 0 ? h('dd', null, plan.constraints.join('; ')) : null,
                      ),
                )
              : null,
            h(
              'div',
              { className: 'pal-row' },
              h('span', { className: 'pal-section-title' }, t('attempts')),
              h('span', { className: 'pal-chip' }, format(t('budget'), { used: attempt.used ?? 0, max: attempt.max ?? 3 })),
            ),
            runs.length === 0
              ? h('div', { className: 'pal-empty' }, `${t('noRuns')} ${t('emptyHint')}`)
              : h(
                  'div',
                  { className: 'pal-attempts' },
                  runs.slice(0, 10).map((run) => {
                    const detail = details[run.runId] || null
                    const isOpen = expanded === run.runId
                    const rawStatus = short(run.status)
                    const runStatus = run.legacy || rawStatus === 'verified' ? 'legacy' : rawStatus
                    const statusLabel = t(`run.${runStatus}`) === `run.${runStatus}` ? runStatus : t(`run.${runStatus}`)
                    const ok = rawStatus === 'protocol_verified' || rawStatus === 'cross_verified'
                    return h(
                      'div',
                      { className: 'pal-attempt', key: run.runId },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'pal-attempt-head',
                          'aria-expanded': isOpen ? 'true' : 'false',
                          onClick: () => expandRun(run.runId),
                        },
                        h('span', { className: 'pal-attempt-title' }, format(t('attempt'), { n: run.attempt ?? '?' })),
                        h('span', { className: 'pal-chip', 'data-ok': ok ? 'true' : 'false' }, statusLabel),
                        h('span', { className: 'pal-attempt-sub' }, short(run.task) || ''),
                        h('span', { className: 'pal-head-spacer' }),
                        h('span', { className: 'pal-attempt-sub' }, duration(run.durationMs)),
                        h('span', { className: 'pal-attempt-sub' }, isOpen ? '▾' : '▸'),
                      ),
                      isOpen
                        ? h(
                            'div',
                            { className: 'pal-attempt-body' },
                            detail === null
                              ? h('div', { className: 'pal-note' }, t('loading'))
                              : renderDetail(detail, t, copy, copied),
                            short(run.reason) !== '' ? h('div', { className: 'pal-error' }, `${t('reason')}: ${run.reason}${run.failureKind ? ` · ${t('failureKind')}: ${run.failureKind}` : ''}`) : null,
                          )
                        : null,
                    )
                  }),
                ),
            h('div', { className: 'pal-foot' }, t('openInChat')),
          ),
        )

        const panelNode = open ? (createPortal ? createPortal(panel, document.body) : panel) : null

        return h(
          'div',
          { className: 'pal-wrap', ref: wrapRef },
          h('style', null, CSS),
          h(
            'button',
            {
              type: 'button',
              className: 'pal-btn',
              role: 'switch',
              'aria-checked': mode === 'on' ? 'true' : 'false',
              'aria-label': format(t('switchLabel'), { mode: savedMode }),
              title: mode === 'on' ? t('titleOn') : t('titleOff'),
              'data-mode': mode,
              'data-loaded': loaded ? 'true' : 'false',
              disabled: sessionId === '' || saving,
              onClick: toggle,
            },
            h('span', { className: 'pal-dot', 'data-phase': phase, 'aria-hidden': true }),
            h('span', { className: 'pal-name' }, 'PAL'),
            h('span', { className: 'pal-state' }, savedMode),
            mode === 'on' ? h('span', { className: 'pal-stage' }, phaseLabel) : null,
          ),
          plan !== null || runs.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'pal-more',
                  ref: moreRef,
                  'aria-expanded': open ? 'true' : 'false',
                  'aria-label': t('inspect'),
                  title: t('inspect'),
                  onClick: openPanel,
                },
                h('span', { className: 'pal-more-label' }, t('runs')),
                h(
                  'svg',
                  {
                    viewBox: '0 0 10 6',
                    width: 9,
                    height: 6,
                    'aria-hidden': true,
                    style: { display: 'block', flex: 'none', opacity: 0.7 },
                  },
                  h('path', {
                    d: 'M1 1l4 4 4-4',
                    fill: 'none',
                    stroke: 'currentColor',
                    strokeWidth: 1.5,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                  }),
                ),
              )
            : null,
          panelNode,
        )
      }
    }

    /**
     * @param {any} detail
     * @param {any} t
     * @param {(value: string, key: string) => void} copy
     * @param {string} copied
     */
    function renderDetail(detail, t, copy, copied) {
      if (!detail) return null
      const primary = detail.primary || null
      const verification = detail.verification || null
      const artifacts = Array.isArray(detail.artifacts) ? detail.artifacts : []
      const sections = []

      if (short(detail.program) !== '') {
        sections.push(
          h(
            'div',
            { className: 'pal-row', key: 'program-row' },
            h('span', { className: 'pal-section-title' }, t('program')),
            h(
              'button',
              {
                type: 'button',
                className: 'pal-link',
                onClick: () => copy(short(detail.program), `${detail.runId}-program`),
              },
              copied === `${detail.runId}-program` ? t('copied') : t('copy'),
            ),
          ),
          h('pre', { className: 'pal-pre', key: 'program' }, short(detail.program)),
        )
      }

      if (primary) {
        sections.push(
          h('div', { className: 'pal-section-title', key: 'exec-title' }, t('execution')),
          h(
            'div',
            { className: 'pal-row', key: 'exec-facts' },
            h('span', { className: 'pal-chip' }, `${t('exitCode')}: ${primary.exitCode === null || primary.exitCode === undefined ? '—' : primary.exitCode}`),
            h('span', { className: 'pal-chip' }, `${t('duration')}: ${duration(primary.durationMs)}`),
            primary.timedOut ? h('span', { className: 'pal-chip', 'data-ok': 'false' }, t('timedOut')) : null,
            primary.denied ? h('span', { className: 'pal-chip', 'data-ok': 'false' }, t('denied')) : null,
            primary.sandbox
              ? h('span', { className: 'pal-chip' }, `${t('sandbox')}: ${primary.sandbox.mode || '—'} · ${primary.sandbox.enforcement || '—'}`)
              : null,
          ),
        )
        if (short(primary.stderr) !== '') {
          sections.push(h('div', { className: 'pal-section-title', key: 'stderr-title' }, t('stderr')), h('pre', { className: 'pal-pre', key: 'stderr' }, short(primary.stderr)))
        }
        if (short(primary.stdout) !== '') {
          sections.push(h('div', { className: 'pal-section-title', key: 'stdout-title' }, t('stdout')), h('pre', { className: 'pal-pre', key: 'stdout' }, short(primary.stdout)))
        }
        if (primary.result !== null && primary.result !== undefined) {
          sections.push(
            h('div', { className: 'pal-section-title', key: 'result-title' }, t('result')),
            h('pre', { className: 'pal-pre', key: 'result' }, JSON.stringify(primary.result, null, 2)),
          )
        }
      }

      if (verification) {
        const verificationStatus = detail.legacy || verification.status === 'verified' ? 'legacy' : verification.status
        const statusLabel = t(`run.${verificationStatus}`) === `run.${verificationStatus}` ? verificationStatus : t(`run.${verificationStatus}`)
        sections.push(
          h('div', { className: 'pal-section-title', key: 'verify-title' }, t('verification')),
          h(
            'div',
            { className: 'pal-row', key: 'verify-facts' },
            h('span', { className: 'pal-chip', 'data-ok': verification.status === 'protocol_verified' || verification.status === 'cross_verified' ? 'true' : 'false' }, statusLabel),
            h(
              'span',
              { className: 'pal-chip' },
              verification.answerAgreement === 'match'
                ? t('match')
                : verification.answerAgreement === 'mismatch'
                  ? t('mismatch')
                  : t('notCompared'),
            ),
          ),
        )
        if (short(verification.summary) !== '') {
          sections.push(h('div', { className: 'pal-note', key: 'verify-summary' }, verification.summary))
        }
        const checks = Array.isArray(verification.checks) ? verification.checks : []
        if (checks.length > 0) {
          sections.push(
            h('div', { className: 'pal-section-title', key: 'checks-title' }, t('checks')),
            h(
              'ul',
              { className: 'pal-checks', key: 'checks' },
              checks.slice(0, 24).map((check, index) => {
                const passed = check && check.passed === true
                const actual = check && check.actual !== undefined ? JSON.stringify(check.actual) : ''
                const expected = check && check.expected !== undefined ? JSON.stringify(check.expected) : ''
                return h(
                  'li',
                  { key: `${index}-${check && check.name ? check.name : index}` },
                  h('span', { className: 'pal-check-mark', 'data-ok': passed ? 'true' : 'false', style: { color: passed ? 'var(--dsw-alias-state-success-primary,#2ea043)' : 'var(--dsw-alias-state-error-primary,#d1242f)' } }, passed ? '✓' : '✗'),
                  h('span', null, `${check && check.name ? check.name : 'check'}${actual !== '' || expected !== '' ? ` — actual ${actual} / expected ${expected}` : ''}${check && check.detail ? ` (${check.detail})` : ''}`),
                )
              }),
            ),
          )
        }
        const cross = verification.crossModel
        if (cross && cross.status && cross.status !== 'not-run' && cross.status !== 'disabled') {
          sections.push(
            h('div', { className: 'pal-section-title', key: 'cross-title' }, `${t('crossModel')}: ${cross.status}${cross.model ? ` (${cross.model.provider}/${cross.model.model})` : ''}`),
            ...(cross.concerns && cross.concerns.length > 0 ? [h('div', { className: 'pal-note', key: 'cross-concerns' }, `${t('concerns')}: ${cross.concerns.join('; ')}`)] : []),
            ...(cross.misinterpretations && cross.misinterpretations.length > 0 ? [h('div', { className: 'pal-note', key: 'cross-mis' }, `${t('misinterpretations')}: ${cross.misinterpretations.join('; ')}`)] : []),
          )
        }
        if (verification.reason) {
          sections.push(h('div', { className: 'pal-error', key: 'verify-reason' }, `${t('reason')}: ${verification.reason}`))
        }
        if (short(verification.stderr) !== '') {
          sections.push(h('div', { className: 'pal-section-title', key: 'verify-stderr-title' }, t('stderr')), h('pre', { className: 'pal-pre', key: 'verify-stderr' }, short(verification.stderr)))
        }
        if (short(verification.stdout) !== '') {
          sections.push(h('div', { className: 'pal-section-title', key: 'verify-stdout-title' }, t('stdout')), h('pre', { className: 'pal-pre', key: 'verify-stdout' }, short(verification.stdout)))
        }
      }

      if (short(detail.verificationProgram) !== '') {
        sections.push(
          h('div', { className: 'pal-section-title', key: 'vprogram-title' }, t('verificationProgram')),
          h('pre', { className: 'pal-pre', key: 'vprogram' }, short(detail.verificationProgram)),
        )
      }

      if (detail.limits) {
        sections.push(h('div', { className: 'pal-note', key: 'limits' }, `${t('requestedLimits')}: ${detail.limits.timeoutMs} ms, ${detail.limits.memoryMb} MB (${detail.limits.source})`))
      }
      if (detail.pinned) {
        sections.push(h('div', { className: 'pal-note', key: 'pinned' }, t('pinned')))
      }
      sections.push(
        h('div', { className: 'pal-section-title', key: 'artifacts-title' }, t('artifacts')),
        detail.directory ? h('div', { className: 'pal-note', key: 'artifact-dir' }, `${t('artifactDirectory')}: ${detail.directory}`) : null,
        artifacts.length === 0
          ? h('div', { className: 'pal-note', key: 'no-artifacts' }, t('noArtifacts'))
          : h(
              'ul',
              { className: 'pal-checks', key: 'artifacts' },
              artifacts.slice(0, 40).map((item, index) =>
                h('li', { key: `${index}-${item && item.name ? item.name : index}` }, h('span', null, item && item.name ? item.name : String(item))),
              ),
            ),
      )

      return sections
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.locale.register(NS, { zh: ZH, en: EN })
        const t = ctx.locale.bind(NS)
        const Control = createControl(ctx, t)
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: 'pal-mode',
              order: 5,
              label: () => t('label'),
            },
            Control,
          ),
        )
      },
    }
  },
})
