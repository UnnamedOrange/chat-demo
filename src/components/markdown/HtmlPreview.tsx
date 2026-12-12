import { useTranslate } from '../../i18n/index.js'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTheme } from '../../app/theme.js'
import {
  HTML_PREVIEW_ALLOW,
  HTML_PREVIEW_MESSAGE_SOURCE,
  HTML_PREVIEW_READY_TYPE,
  HTML_PREVIEW_SANDBOX,
  HTML_PREVIEW_STREAM_TYPE,
  HTML_PREVIEW_TRUSTED_SANDBOX,
  renderHtml,
  renderHtmlStream,
} from '../../services/markdown/html.js'
import { buildHtmlStreamDocument } from '../../services/markdown/htmlStream.js'
import { PreviewExpandButton } from './PreviewExpandButton.js'
import { PreviewRefreshButton } from './PreviewRefreshButton.js'

const MAX_HEIGHT = 560
const INITIAL_HEIGHT = 360

/** 高度消息来自预览 iframe，只限制最大值并取整；短内容按实际高度显示。 */
const clampHeight = (height: number) => Math.round(Math.min(MAX_HEIGHT, height))

/**
 * HTML 预览：流式阶段加载一次外壳 iframe，后续快照用 postMessage 增量合并；
 * 围栏闭合后再按完整文档重新渲染，脚本与信任状态都只在这时生效。
 */
export const HtmlPreview = memo(function HtmlPreview({
  code,
  loading,
  closed = false,
  expanded,
  trusted = false,
  trustPending = false,
  onToggleExpand,
  onReadyChange,
  onRefreshReady,
}: {
  code: string
  loading: boolean
  closed?: boolean
  expanded: boolean
  trusted?: boolean
  /** 闭合后仍在计算信任哈希；期间保留流式画面，避免已信任的块先按不透明沙箱加载一遍。 */
  trustPending?: boolean
  onToggleExpand: () => void
  onReadyChange: (ready: boolean) => void
  onRefreshReady?: (refresh: (() => void) | null) => void
}) {
  const t = useTranslate()
  const dark = useTheme() === 'dark'
  const [height, setHeight] = useState(INITIAL_HEIGHT)
  const [reloadToken, setReloadToken] = useState(0)
  const [shellReady, setShellReady] = useState(false)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const loadedDocRef = useRef<string | null>(null)
  /** 当前文档是否已经拿到第一次有效测量；之后只接受变高，避免自适应内容随视口反复收缩。 */
  const measuredRef = useRef(false)
  /** 外壳文档只按首次挂载时的主题构造，之后主题变化通过快照更新。 */
  const [initialDark] = useState(dark)
  const streamDocument = useMemo(() => buildHtmlStreamDocument(initialDark), [initialDark])
  /** 流式阶段是否真的显示过外壳，决定闭合后等哈希时还要不要沿用这张画面。 */
  const shownStreamRef = useRef(false)
  const hasContent = code.trim() !== ''
  // 闭合后在信任哈希算完前继续沿用流式画面，避免预览闪回占位文案再重载。
  const shellVisible = hasContent && (!closed || (trustPending && shownStreamRef.current))
  const snapshot = useMemo(
    () => (shellVisible ? renderHtmlStream(code, dark) : null),
    [shellVisible, code, dark]
  )
  const finalDocument = useMemo(
    () => (closed && !trustPending ? renderHtml(code, dark) : null),
    [closed, trustPending, code, dark]
  )
  const srcDoc = shellVisible ? streamDocument : finalDocument
  const frameKey = `${shellVisible ? 'stream' : 'final'}-${trusted ? 'trusted' : 'plain'}-${reloadToken}`
  /** 重新加载预览：先清掉加载标记，避免重挂后的首次加载被误判为页面自行导航而再次重挂。 */
  const refresh = useCallback(() => {
    loadedDocRef.current = null
    setReloadToken((token) => token + 1)
  }, [])
  useEffect(() => {
    onRefreshReady?.(refresh)
    return () => onRefreshReady?.(null)
  }, [onRefreshReady, refresh])
  useEffect(() => {
    if (!closed && hasContent) {
      shownStreamRef.current = true
    }
  }, [closed, hasContent])
  // 切换沙箱、模式或手动刷新都会重挂 iframe，重置高度并等待新文档重新就绪。
  useLayoutEffect(() => {
    loadedDocRef.current = null
    setShellReady(false)
  }, [frameKey])
  useLayoutEffect(() => {
    measuredRef.current = false
  }, [frameKey, srcDoc])
  useEffect(() => {
    if (srcDoc) {
      setHeight(INITIAL_HEIGHT)
    }
  }, [frameKey, srcDoc])
  const handleLoad = () => {
    if (loadedDocRef.current === srcDoc) {
      // 链接或脚本把 iframe 导航走时，重挂原始文档。
      loadedDocRef.current = null
      setReloadToken((token) => token + 1)
      return
    }
    loadedDocRef.current = srcDoc
  }

  // 用 layoutEffect 在 iframe 开始解析前挂好监听，避免外壳的 ready 消息先到而丢失。
  useLayoutEffect(() => {
    if (!srcDoc) {
      return
    }
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) {
        return
      }
      const data: unknown = event.data
      if (typeof data !== 'object' || data === null) {
        return
      }
      const { source, type, height: nextHeight } = data as Record<string, unknown>
      if (source !== HTML_PREVIEW_MESSAGE_SOURCE) {
        return
      }
      if (type === 'escape') {
        if (expanded) {
          onToggleExpand()
        }
        return
      }
      if (type === HTML_PREVIEW_READY_TYPE) {
        setShellReady(true)
        return
      }
      if (type !== 'resize') {
        return
      }
      if (typeof nextHeight !== 'number' || !Number.isFinite(nextHeight)) {
        return
      }
      const next = clampHeight(nextHeight)
      // 外壳挂载时 body 还是空的，先等第一个有内容的快照；完整文档则以首次测量为准。
      if (!measuredRef.current) {
        if (shellVisible && next === 0) {
          return
        }
        measuredRef.current = true
        setHeight(next)
        return
      }
      // 自适应页面会把 iframe 视口算进自身高度，收缩会再次触发收缩；首次测量后只接受变高。
      setHeight((current) => (next > current ? next : current))
    }
    window.addEventListener('message', handleMessage)
    return () => {
      window.removeEventListener('message', handleMessage)
    }
  }, [expanded, onToggleExpand, shellVisible, srcDoc])

  // 外壳就绪或内容变化后推送最新快照；外壳还没挂好时由就绪消息触发这次推送。
  useEffect(() => {
    if (!shellVisible || !shellReady || !snapshot) {
      return
    }
    iframeRef.current?.contentWindow?.postMessage(
      {
        source: HTML_PREVIEW_MESSAGE_SOURCE,
        type: HTML_PREVIEW_STREAM_TYPE,
        snapshot,
      },
      '*'
    )
  }, [shellReady, shellVisible, snapshot])

  // 标题栏只在 iframe 真正可交互时提供展开与信任入口；流式外壳就绪后即可展开。
  const ready = Boolean(hasContent && srcDoc && (!shellVisible || shellReady))
  useEffect(() => {
    onReadyChange(ready)
  }, [ready, onReadyChange])

  if (!hasContent) {
    return (
      <div className="md-html-preview">
        <div className="md-html-status" role="status">
          {closed || !loading ? t('htmlEmpty') : t('htmlLoading')}
        </div>
      </div>
    )
  }

  // 空 body（如 frameset）无法安全合并快照，按预览失败处理。
  if (shellVisible && !snapshot) {
    return (
      <div className="md-html-preview">
        <div className="md-html-status" role="status">
          {t('htmlRenderFail')}
        </div>
      </div>
    )
  }

  if (!srcDoc) {
    return (
      <div className="md-html-preview">
        <div className="md-html-status" role="status">
          {trustPending ? t('htmlTrustChecking') : t('htmlRenderFail')}
        </div>
      </div>
    )
  }

  return (
    <div className={`md-html-preview md-preview-surface${expanded ? ' md-preview-expanded' : ''}`}>
      <div className="md-preview-action">
        <PreviewRefreshButton onRefresh={refresh} />
        <PreviewExpandButton expanded={expanded} onToggle={onToggleExpand} />
      </div>
      <iframe
        key={frameKey}
        ref={iframeRef}
        className="md-html-frame"
        // 流式阶段只有未完成的代码，始终使用不含 allow-same-origin 的不透明沙箱。
        sandbox={!shellVisible && trusted ? HTML_PREVIEW_TRUSTED_SANDBOX : HTML_PREVIEW_SANDBOX}
        allow={HTML_PREVIEW_ALLOW}
        referrerPolicy="no-referrer"
        title={t('htmlFrameTitle')}
        srcDoc={srcDoc}
        onLoad={handleLoad}
        style={expanded ? undefined : { height }}
      />
    </div>
  )
})
