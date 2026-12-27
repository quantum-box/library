/*
 * Runs inside the sandboxed artifact frame while its Design tab is open. The
 * frame has an opaque origin, so the app cannot reach into it: this draws the
 * selection, handles the pointer and keyboard, and reports each edit to the app,
 * which validates it and patches the source (see htmlSourceEdit.ts).
 *
 * Loaded as text (`?raw`), so it is neither bundled nor transpiled: keep it to
 * syntax every supported browser runs. It goes in before the document's own
 * scripts, so its capture listeners win.
 */
(function () {
  var ATTRIBUTE = 'data-library-node'
  var DRAG_THRESHOLD = 4
  var selected = null
  var hovered = null
  var drag = null
  var editing = null
  var host = null
  var outline = null
  var hoverOutline = null
  var handles = []

  if (document.currentScript) document.currentScript.remove()

  function send(message) {
    message.channel = 'library-design'
    window.parent.postMessage(message, '*')
  }

  function idOf(element) {
    return Number(element.getAttribute(ATTRIBUTE))
  }

  function byId(id) {
    return id === null ? null : document.querySelector('[' + ATTRIBUTE + '="' + id + '"]')
  }

  function nodeAt(event) {
    var target = event.target
    if (target && target.nodeType !== 1) target = target.parentElement
    return target && target.closest ? target.closest('[' + ATTRIBUTE + ']') : null
  }

  // The browser resolves any CSS color to pixels; '' stands for transparent.
  function hex(color) {
    var canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    var context = canvas.getContext('2d')
    if (!context) return ''
    context.fillStyle = color
    context.fillRect(0, 0, 1, 1)
    var data = context.getImageData(0, 0, 1, 1).data
    if (data[3] === 0) return ''
    return '#' + [data[0], data[1], data[2]].map(function (channel) {
      return channel.toString(16).padStart(2, '0')
    }).join('')
  }

  function same(values) {
    return values.every(function (value) { return value === values[0] }) ? parseFloat(values[0]) : null
  }

  function offsets(style) {
    if (!style.translate || style.translate === 'none') return ['0px', '0px']
    var parts = style.translate.match(/(?:calc\([^)]*\)|[^\s]+)/g) || []
    return [parts[0] || '0px', parts[1] || '0px']
  }

  function pixels(offset) {
    return /^-?[\d.]+px$/.test(offset) ? parseFloat(offset) : null
  }

  function moved(offset, delta) {
    var value = pixels(offset)
    if (value !== null) return Math.round(value + delta) + 'px'
    return delta ? 'calc(' + offset.replace(/^calc\((.*)\)$/, '$1') + ' + ' + Math.round(delta) + 'px)' : offset
  }

  function report() {
    if (!selected) return send({ kind: 'select', selection: null })
    var style = getComputedStyle(selected)
    var rect = selected.getBoundingClientRect()
    var offset = offsets(style)
    send({
      kind: 'select',
      selection: {
        id: idOf(selected),
        tag: selected.tagName.toLowerCase(),
        x: pixels(offset[0]),
        y: pixels(offset[1]),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        color: hex(style.color),
        background: hex(style.backgroundColor),
        fontSize: parseFloat(style.fontSize),
        fontWeight: style.fontWeight,
        textAlign: style.textAlign,
        padding: same([style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]),
        radius: same([
          style.borderTopLeftRadius, style.borderTopRightRadius,
          style.borderBottomRightRadius, style.borderBottomLeftRadius,
        ]),
      },
    })
  }

  function select(element) {
    selected = element
    report()
  }

  // `translate` and sizes do nothing on inline text, so it becomes a box first.
  function boxed(element, styles) {
    var geometry = 'translate' in styles || 'width' in styles || 'height' in styles
    var replaced = /^(img|svg|video|canvas|iframe|input|textarea|select|button)$/i.test(element.tagName)
    if (geometry && !replaced && getComputedStyle(element).display === 'inline') {
      styles.display = 'inline-block'
    }
    return styles
  }

  // Sizes are what the outline shows (the border box); CSS may count less.
  function cssSize(element, side, size) {
    var style = getComputedStyle(element)
    var extra = 0
    if (style.boxSizing !== 'border-box') {
      var edges = side === 'width' ? ['Left', 'Right'] : ['Top', 'Bottom']
      edges.forEach(function (edge) {
        extra += parseFloat(style['padding' + edge]) || 0
        extra += parseFloat(style['border' + edge + 'Width']) || 0
      })
    }
    return Math.max(0, Math.round(size - extra)) + 'px'
  }

  function show(element, styles) {
    Object.keys(styles).forEach(function (name) {
      if (styles[name] === null) element.style.removeProperty(name)
      else element.style.setProperty(name, styles[name])
    })
  }

  function commit(element, styles) {
    show(element, styles)
    send({ kind: 'styles', id: idOf(element), styles: styles })
    report()
  }

  function nudge(dx, dy) {
    var offset = offsets(getComputedStyle(selected))
    commit(selected, boxed(selected, { translate: moved(offset[0], dx) + ' ' + moved(offset[1], dy) }))
  }

  /* Text: one text node at a time, so the markup around it is never involved. */

  function textNodes(element) {
    return Array.prototype.filter.call(element.childNodes, function (node) { return node.nodeType === 3 })
  }

  function textAt(event, element) {
    var node = null
    if (document.caretPositionFromPoint) {
      var position = document.caretPositionFromPoint(event.clientX, event.clientY)
      node = position && position.offsetNode
    } else if (document.caretRangeFromPoint) {
      var range = document.caretRangeFromPoint(event.clientX, event.clientY)
      node = range && range.startContainer
    }
    return node && node.nodeType === 3 && node.parentElement === element && node.nodeValue.trim() ? node : null
  }

  function startEditing(element, node) {
    var nodes = textNodes(element)
    var text = node || nodes.find(function (candidate) { return candidate.nodeValue.trim() })
    if (!text) return
    var span = document.createElement('span')
    editing = { id: idOf(element), index: nodes.indexOf(text), before: text.nodeValue, text: text, span: span }
    text.replaceWith(span)
    span.textContent = editing.before
    span.contentEditable = 'plaintext-only'
    if (span.contentEditable !== 'plaintext-only') span.contentEditable = 'true'
    span.style.setProperty('outline', 'none')
    span.style.setProperty('cursor', 'text')
    span.style.setProperty('user-select', 'text')
    span.style.setProperty('-webkit-user-select', 'text')
    span.focus()
    window.getSelection().selectAllChildren(span)
  }

  function finishEditing(keep) {
    if (!editing) return
    var edit = editing
    editing = null
    var after = keep ? edit.span.textContent : edit.before
    // The browser types a no-break space where a plain one would collapse.
    if (edit.before.indexOf('\u00a0') === -1) after = after.replace(/\u00a0/g, ' ')
    edit.text.nodeValue = after
    if (after) edit.span.replaceWith(edit.text)
    else edit.span.remove()
    if (after !== edit.before) {
      send({ kind: 'text', id: edit.id, index: edit.index, before: edit.before, after: after })
    }
    report()
  }

  /* Pointer */

  function handleAt(event) {
    var path = event.composedPath()
    return handles.find(function (handle) { return path.indexOf(handle.element) !== -1 }) || null
  }

  function onPointerDown(event) {
    if (!event.isTrusted) return
    if (editing) {
      if (event.composedPath().indexOf(editing.span) !== -1) return event.stopImmediatePropagation()
      finishEditing(true)
    }
    event.stopImmediatePropagation()
    if (event.button !== 0) return
    window.focus()
    var handle = handleAt(event)
    var element = handle ? selected : nodeAt(event)
    if (!handle && element !== selected) select(element)
    // A finger that is not on a handle is scrolling.
    if (!element || element === document.body || (!handle && event.pointerType === 'touch')) return
    event.preventDefault()
    var rect = element.getBoundingClientRect()
    drag = {
      element: element,
      handle: handle,
      x: event.clientX,
      y: event.clientY,
      width: rect.width,
      height: rect.height,
      offset: offsets(getComputedStyle(element)),
      inline: element.getAttribute('style'),
      styles: null,
    }
  }

  function onPointerMove(event) {
    if (editing) return
    event.stopImmediatePropagation()
    if (!drag) {
      hovered = handleAt(event) ? null : nodeAt(event)
      return
    }
    var dx = event.clientX - drag.x
    var dy = event.clientY - drag.y
    if (!drag.styles && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
    hovered = null
    var styles = {}
    if (drag.handle) {
      if (drag.handle.x) styles.width = cssSize(drag.element, 'width', drag.width + dx)
      if (drag.handle.y) styles.height = cssSize(drag.element, 'height', drag.height + dy)
    } else {
      styles.translate = moved(drag.offset[0], dx) + ' ' + moved(drag.offset[1], dy)
    }
    // `display` is only decided once: after the first move it is a box already.
    var display = drag.styles && drag.styles.display
    drag.styles = boxed(drag.element, styles)
    if (display) drag.styles.display = display
    // An author's transition would make the element trail the pointer.
    drag.element.style.setProperty('transition', 'none')
    show(drag.element, drag.styles)
  }

  function restoreInline() {
    if (drag.inline === null) drag.element.removeAttribute('style')
    else drag.element.style.cssText = drag.inline
  }

  function onPointerUp(event) {
    if (editing) return
    event.stopImmediatePropagation()
    if (!drag) return
    var done = drag
    if (done.styles) restoreInline()
    drag = null
    if (done.styles) commit(done.element, done.styles)
  }

  function cancelDrag() {
    if (!drag) return
    if (drag.styles) restoreInline()
    drag = null
    report()
  }

  function onDoubleClick(event) {
    if (!event.isTrusted) return
    event.stopImmediatePropagation()
    if (editing) return
    event.preventDefault()
    var element = nodeAt(event)
    if (!element || handleAt(event)) return
    select(element)
    startEditing(element, textAt(event, element))
  }

  function swallow(event) {
    if (editing && event.composedPath().indexOf(editing.span) !== -1) {
      event.stopImmediatePropagation()
      // A label, link or button must not act on a click that places the caret.
      if (event.type === 'click') event.preventDefault()
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  /* Keyboard */

  var ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

  // Command on Apple platforms, where Ctrl+letter edits text; Ctrl elsewhere.
  function hasShortcutModifier(event) {
    return /Mac|iPhone|iPad|iPod/.test(navigator.platform)
      ? event.metaKey && !event.ctrlKey
      : event.metaKey || event.ctrlKey
  }

  function onKeyDown(event) {
    if (!event.isTrusted) return
    event.stopImmediatePropagation()
    if (editing) {
      // Enter that confirms an IME conversion is not the end of the edit.
      if (event.isComposing || event.keyCode === 229) return
      if (hasShortcutModifier(event) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        save()
        return
      }
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault()
        finishEditing(event.key === 'Enter')
      }
      return
    }
    var key = event.key.toLowerCase()
    var command = null
    if (event.metaKey || event.ctrlKey) {
      if (!hasShortcutModifier(event)) return
      if (key === 'z') command = event.shiftKey ? 'redo' : 'undo'
      else if (key === 'y') command = 'redo'
      else if (key === 's') command = 'save'
      else if (key === 'd' && selected) command = 'duplicate'
      if (!command) return
    } else if (event.key === 'Escape') {
      if (drag) cancelDrag()
      else if (selected) selectParent()
      return event.preventDefault()
    } else if (!selected) {
      return
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      command = 'remove'
    } else if (event.key === 'Enter') {
      event.preventDefault()
      return startEditing(selected, null)
    } else if (ARROWS[event.key]) {
      event.preventDefault()
      var step = event.shiftKey ? 10 : 1
      if (selected !== document.body) nudge(ARROWS[event.key][0] * step, ARROWS[event.key][1] * step)
      return
    } else {
      return
    }
    event.preventDefault()
    send({ kind: 'command', command: command })
  }

  // Text still being typed goes out first, so the save that follows has it.
  function save() {
    finishEditing(true)
    send({ kind: 'command', command: 'save' })
  }

  function selectParent() {
    var parent = selected && selected.parentElement
    select(parent ? parent.closest('[' + ATTRIBUTE + ']') : null)
  }

  /* Overlay: a shadow root outside <body>, so no author style or selector sees it. */

  function box(border) {
    var element = document.createElement('div')
    element.style.cssText = 'position:fixed;display:none;box-sizing:border-box;pointer-events:none;border:' + border
    return element
  }

  function buildOverlay() {
    host = document.createElement('div')
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647'
    // Open, because a closed root hides the handles from `composedPath()`.
    var root = host.attachShadow({ mode: 'open' })
    hoverOutline = box('1px solid #1557ff')
    outline = box('2px solid #1557ff')
    root.append(hoverOutline, outline)
    handles = [
      { x: true, y: false, css: 'right:-6px;top:calc(50% - 5px);cursor:ew-resize' },
      { x: false, y: true, css: 'bottom:-6px;left:calc(50% - 5px);cursor:ns-resize' },
      { x: true, y: true, css: 'right:-6px;bottom:-6px;cursor:nwse-resize' },
    ].map(function (handle) {
      var element = document.createElement('div')
      element.style.cssText = 'position:absolute;width:10px;height:10px;box-sizing:border-box;background:#fff;'
        + 'border:2px solid #1557ff;border-radius:2px;pointer-events:auto;touch-action:none;' + handle.css
      outline.append(element)
      return { element: element, x: handle.x, y: handle.y }
    })
    document.documentElement.append(host)
  }

  function place(frame, element) {
    if (!element || !element.isConnected) {
      frame.style.display = 'none'
      return
    }
    var rect = element.getBoundingClientRect()
    frame.style.display = 'block'
    frame.style.left = rect.left + 'px'
    frame.style.top = rect.top + 'px'
    frame.style.width = rect.width + 'px'
    frame.style.height = rect.height + 'px'
  }

  function draw() {
    place(outline, selected)
    place(hoverOutline, hovered === selected ? null : hovered)
    handles.forEach(function (handle) {
      handle.element.style.display = editing || selected === document.body ? 'none' : 'block'
    })
    requestAnimationFrame(draw)
  }

  /* App to frame */

  window.addEventListener('message', function (event) {
    var message = event.data
    if (event.source !== window.parent || !message || message.channel !== 'library-design') return
    event.stopImmediatePropagation()
    if (message.action === 'restore') {
      window.scrollTo({ left: message.x, top: message.y, behavior: 'instant' })
      select(byId(message.id))
    } else if (message.action === 'save') {
      save()
    } else if (message.action === 'parent') {
      finishEditing(true)
      selectParent()
    } else if (message.action === 'apply') {
      finishEditing(true)
      var element = byId(message.id)
      if (!element) return
      var styles = {}
      Object.keys(message.styles).forEach(function (name) {
        var value = message.styles[name]
        styles[name] = typeof value === 'number' ? cssSize(element, name, value) : value
      })
      commit(element, boxed(element, styles))
    }
  }, true)

  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('pointermove', onPointerMove, true)
  window.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('pointercancel', cancelDrag, true)
  window.addEventListener('dblclick', onDoubleClick, true)
  window.addEventListener('keydown', onKeyDown, true)
  ;['click', 'auxclick', 'submit', 'dragstart', 'selectstart'].forEach(function (type) {
    window.addEventListener(type, swallow, true)
  })
  ;['mousedown', 'mouseup', 'keyup', 'keypress'].forEach(function (type) {
    window.addEventListener(type, function (event) { event.stopImmediatePropagation() }, true)
  })
  window.addEventListener('blur', function () { finishEditing(true) })
  document.documentElement.addEventListener('pointerleave', function () { hovered = null })
  window.addEventListener('scroll', function () {
    send({ kind: 'scroll', x: window.scrollX, y: window.scrollY })
  }, { passive: true })

  function start() {
    buildOverlay()
    draw()
    send({ kind: 'ready' })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
