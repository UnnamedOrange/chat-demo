import morphdomSource from 'morphdom/dist/morphdom-umd.min.js?raw'
import {
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_MESSAGE_SOURCE,
  HTML_PREVIEW_READY_TYPE,
  HTML_PREVIEW_RUNTIME_SCRIPT,
  HTML_PREVIEW_STREAM_TYPE,
  HTML_PREVIEW_UPDATE_EVENT,
  htmlPreviewBaseStyle,
} from './html.js'

/** 内联脚本遇到 `</script` 会提前闭合标签，库源码写进 srcdoc 前统一转义。 */
const escapeInlineScript = (source: string) => source.replace(/<\/script/gi, '<\\/script')

/** 外壳文档里的合并脚本：收到快照只更新 head 容器与 body，不重载 iframe。 */
const streamScript = `(() => {
  const source = ${JSON.stringify(HTML_PREVIEW_MESSAGE_SOURCE)}
  const streamType = ${JSON.stringify(HTML_PREVIEW_STREAM_TYPE)}
  const readyType = ${JSON.stringify(HTML_PREVIEW_READY_TYPE)}
  const updateEvent = ${JSON.stringify(HTML_PREVIEW_UPDATE_EVENT)}

  // 直接写在 head 里的 div 会被解析器移到 body，因此由脚本创建固定容器。
  // 用户 head 内容留在容器内，CSP、基础样式与外壳脚本不受合并影响。
  const headHost = document.createElement('div')
  document.head.appendChild(headHost)

  const apply = (snapshot) => {
    document.documentElement.style.colorScheme = snapshot.dark ? 'dark' : 'light'
    const head = document.createElement('div')
    head.innerHTML = snapshot.head
    morphdom(headHost, head, { childrenOnly: true })
    const body = document.createElement('body')
    body.innerHTML = snapshot.body
    morphdom(document.body, body, { childrenOnly: true })
    dispatchEvent(new Event(updateEvent))
  }

  addEventListener('message', (event) => {
    if (event.source !== parent) {
      return
    }
    const data = event.data
    if (!data || data.source !== source || data.type !== streamType) {
      return
    }
    const snapshot = data.snapshot
    if (!snapshot || typeof snapshot.head !== 'string' || typeof snapshot.body !== 'string') {
      return
    }
    apply(snapshot)
  })

  // 脚本在 head 里执行时 body 还没解析出来，等解析完再通知宿主推送快照。
  addEventListener(
    'DOMContentLoaded',
    () => parent.postMessage({ source, type: readyType }, '*'),
    { once: true }
  )
})()
`

/** 流式预览的外壳文档：iframe 只加载一次，后续快照通过 postMessage 合并进来。 */
export const buildHtmlStreamDocument = (dark: boolean): string => `<!doctype html>
<html>
<head>
<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">
<meta charset="utf-8">
<style>${htmlPreviewBaseStyle(dark)}</style>
<script>${escapeInlineScript(HTML_PREVIEW_RUNTIME_SCRIPT)}</script>
<script>${escapeInlineScript(morphdomSource)}</script>
<script>${escapeInlineScript(streamScript)}</script>
</head>
<body></body>
</html>`
