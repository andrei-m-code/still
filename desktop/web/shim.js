// Stands where the Mac app's WebKit bridge stands, so the UI runs as it is. Requests and messages go to the Go
// program over the webview's message channel. Menus and dialogs, which the Mac draws natively, are drawn here.
(() => {
  // In a browser (web/) there is no Go program: what answers in its place is given.
  const native = window.__STILL_NATIVE__
  const webview = window.chrome?.webview
  const raw = native ? () => {} : webview ? s => webview.postMessage(s) : s => window.webkit.messageHandlers.external.postMessage(s)
  const epoch = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  let seq = 0, requests = 0
  const waiting = new Map()
  const post = o => raw(JSON.stringify({ e: epoch, n: ++seq, ...o }))
  const call = (m, a) => new Promise((resolve, reject) => {
    const id = ++requests
    waiting.set(id, [resolve, reject])
    post({ id, m, a })
  })

  window.__reply = (e, id, result, error) => {
    const w = e === epoch && waiting.get(id)
    if (!w) return
    waiting.delete(id)
    if (error == null) w[0](result)
    else w[1](new Error(error))
  }

  // A file or link dragged onto the window would otherwise be opened in a window of its own, over the app. Files
  // are taken. Only WebView2 knows their paths: it hands them to the program with a message of this form, and they
  // come back through handlePlatformFileDrop. In a browser the page gets the files themselves. A menu or dialog
  // takes no drop.
  const web = window.__STILL_BOOT__?.web
  for (const type of ['dragenter', 'dragover', 'drop']) {
    window.addEventListener(type, e => {
      const types = e.dataTransfer?.types
      if (!types?.includes('Files') && !types?.includes('text/uri-list')) return
      e.preventDefault()
      const takes = types.includes('Files') && !layers.length && (web || webview?.postMessageWithAdditionalObjects)
      e.dataTransfer.dropEffect = takes ? 'copy' : 'none'
      if (takes) window.__still?.over(type === 'drop' ? -1 : e.clientX, type === 'drop' ? -1 : e.clientY)
      if (!takes || type !== 'drop' || !e.dataTransfer.files.length) return
      if (web) { // a folder comes as a file that can't be read
        const dirs = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(x => x?.isDirectory).map(x => x.name)
        window.__still.drop([...e.dataTransfer.files].map(f => (dirs.includes(f.name) ? { path: '/' + f.name, dir: true } : f)), e.clientX, e.clientY)
      } else {
        webview.postMessageWithAdditionalObjects(`file:drop:${Math.round(e.clientX)}:${Math.round(e.clientY)}`, [...e.dataTransfer.files])
      }
    }, true)
  }
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) window.__still?.over(-1, -1) }, true)
  window._wails = { handlePlatformFileDrop: async (paths, x, y) => {
    // What was dragged from a browser or a mail may be no file on disk, and has no path.
    const items = await Promise.all(paths.filter(Boolean).map(async p => {
      const path = p.replaceAll('\\', '/')
      return { path, dir: !!JSON.parse(await call('fs.stat', { path })).dir }
    }))
    if (items.length) window.__still.drop(items, x, y)
  } }

  // ---------------------------------------------------------------- elements

  const el = (tag, props = {}, ...kids) => {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
      else if (k === 'class') node.className = v
      else if (v !== undefined && v !== false) node.setAttribute(k, v === true ? '' : v)
    }
    node.append(...kids.filter(k => k != null && k !== false))
    return node
  }

  // A menu or dialog is one layer over the page. It takes the keys while it is up, and gives the focus back.
  let layers = []
  const layer = (cls, onDismiss) => {
    const back = document.activeElement
    const node = el('div', { class: 'pf-layer ' + cls, tabindex: '-1' })
    const close = () => {
      node.remove()
      layers = layers.filter(x => x !== node)
      back?.focus?.({ preventScroll: true })
    }
    node.addEventListener('pointerdown', e => { if (e.target === node) { e.preventDefault(); onDismiss() } })
    node.addEventListener('contextmenu', e => { e.preventDefault(); if (e.target === node) onDismiss() })
    document.body.append(node)
    layers.push(node)
    return { node, close }
  }
  for (const type of ['keydown', 'keyup', 'keypress']) {
    window.addEventListener(type, e => {
      const top = layers.at(-1)
      if (!top) return
      e.stopImmediatePropagation()
      if (type === 'keydown') top.onkey?.(e)
    }, true)
  }

  // ---------------------------------------------------------------- menu

  const swatch = c => el('span', { class: 'pf-swatch', style: `background:${c[0]};color:${c[2]}` }, '❯')
  // One of the page's marks, as the picture it drew: in its own colors, or (`mono`) in the color of the text.
  const mark = it => el('span', { class: 'pf-mark' + (it.mono ? ' mono' : ''),
    style: !it.image ? undefined : it.mono ? `-webkit-mask-image:url(${it.image});mask-image:url(${it.image})` : `background-image:url(${it.image})` })

  function menu({ items = [], x = 0, y = 0 }) {
    return new Promise(resolve => {
      let done = false
      const panels = []
      const finish = picked => {
        if (done) return
        done = true
        ui.close()
        resolve(picked)
      }
      const ui = layer('pf-menu-layer', () => finish(null))
      ui.node.onkey = e => { if (e.key === 'Escape') finish(null) }

      const place = (panel, left, top, flipFrom) => {
        ui.node.append(panel)
        const r = panel.getBoundingClientRect()
        if (left + r.width > innerWidth - 6) left = flipFrom !== undefined ? flipFrom - r.width : innerWidth - r.width - 6
        if (top + r.height > innerHeight - 6) top = Math.max(6, innerHeight - r.height - 6)
        panel.style.left = Math.max(6, left) + 'px'
        panel.style.top = top + 'px'
      }
      const cut = depth => { while (panels.length > depth) panels.pop().remove() }

      const open = (list, left, top, depth, flipFrom) => {
        cut(depth)
        const panel = el('div', { class: 'pf-menu', role: 'menu' })
        const checks = list.some(i => i.checked), marks = list.some(i => i.image)
        for (const it of list) {
          if (it.sep) { panel.append(el('hr')); continue }
          if (it.header) { panel.append(el('div', { class: 'pf-head' }, it.title || '')); continue }
          if (it.slider?.length) {
            const name = el('span', {}, it.slider[it.value || 0] || '')
            const input = el('input', { type: 'range', min: 0, max: Math.max(1, it.slider.length - 1), step: 1, value: it.value || 0, 'aria-label': it.title,
              oninput: e => { name.textContent = it.slider[+e.target.value] },
              onchange: e => finish(`${it.id}:${e.target.value}`) })
            panel.append(el('div', { class: 'pf-slider' }, el('div', {}, el('b', {}, it.title || ''), name), input))
            continue
          }
          if (it.grid?.length) {
            panel.append(el('div', { class: 'pf-grid' }, ...it.grid.map((cell, n) => el('button', { class: n === it.value ? 'on' : '', onclick: () => finish(`${it.id}:${n}`) },
              swatch(cell.swatch || []), el('span', {}, cell.title || '')))))
            continue
          }
          const row = el('button', { class: 'pf-item', role: 'menuitem', disabled: it.enabled === false },
            checks && el('span', { class: 'pf-check' }, it.checked ? '✓' : ''),
            it.swatch?.length === 6 && swatch(it.swatch),
            marks && mark(it),
            el('span', { class: 'pf-title' }, it.title || '', it.note ? el('small', {}, it.note) : null),
            it.key && el('span', { class: 'pf-key' }, it.key),
            it.sub && el('span', { class: 'pf-arrow' }, '›'))
          row.addEventListener('pointerenter', () => {
            if (it.sub && it.enabled !== false) {
              const r = row.getBoundingClientRect()
              open(it.sub, r.right - 2, r.top - 5, depth + 1, r.left + 2)
            } else cut(depth + 1)
          })
          row.addEventListener('click', () => { if (!it.sub) finish(it.id ?? null) })
          panel.append(row)
        }
        panels.push(panel)
        place(panel, left, top, flipFrom)
      }
      open(items, x, y, 0)
      ui.node.focus({ preventScroll: true })
    })
  }

  // ---------------------------------------------------------------- dialogs

  function dialog(title, message, body, buttons, primary, cancel, destructive) {
    return new Promise(resolve => {
      const finish = i => { ui.close(); resolve(i) }
      const ui = layer('pf-dialog-layer', () => {})
      const row = buttons.map((label, i) => el('button', { class: (i === primary ? 'primary' : '') + (i === destructive ? ' destructive' : ''), onclick: () => finish(i) }, label))
      ui.node.append(el('div', { class: 'pf-dialog', role: 'dialog', 'aria-modal': 'true' },
        el('h2', {}, title || ''), message ? el('p', {}, message) : null, body, el('div', { class: 'pf-buttons' }, ...row)))
      ui.node.onkey = e => {
        if (e.key === 'Escape') { e.preventDefault(); finish(cancel) }
        else if (e.key === 'Enter' && document.activeElement?.tagName !== 'BUTTON') { e.preventDefault(); finish(primary) }
        else if (e.key === 'Tab') {
          e.preventDefault()
          const all = [...ui.node.querySelectorAll('input, button')]
          const at = all.indexOf(document.activeElement)
          all[(at + (e.shiftKey ? -1 : 1) + all.length) % all.length]?.focus()
        }
      }
      const first = ui.node.querySelector('input') ?? row[primary]
      first?.focus()
      first?.select?.()
    })
  }

  const alert = ({ title, message, buttons = ['OK'], destructive = -1, cancel = -1 }) =>
    dialog(title, message, null, buttons, 0, cancel >= 0 ? cancel : buttons.length - 1, destructive)

  async function prompt({ title, message, fields = [], ok = 'OK', cancel = 'Cancel' }) {
    const inputs = fields.map(f => el('input', { type: 'text', value: f.value || '', placeholder: f.placeholder, class: f.mono ? 'mono' : '', spellcheck: 'false' }))
    const body = el('div', { class: 'pf-fields' }, ...fields.flatMap((f, i) => [f.label ? el('label', {}, f.label) : null, inputs[i]]))
    const at = await dialog(title, message, body, [ok, cancel], 0, 1, -1)
    return at === 0 ? inputs.map(i => i.value) : null
  }

  const drawn = { menu, alert, prompt }

  async function request({ m, a }) {
    if (drawn[m] && !a?.host) return JSON.stringify(await drawn[m](a))
    return native ? native.rpc(m, a) : call(m, a)
  }

  window.__STILL_HOST__ = {
    rpc: { postMessage: request },
    still: { postMessage: ({ m, a }) => native ? native.send(m, a) : post({ m, a }) },
  }
  // Wails holds scripts for the page back until it hears this.
  raw('wails:runtime:ready')
})()
