import { describe, expect, it } from 'vitest'
import {
  duplicateNode, mergeStyle, removeNode, reorderNode, setStyles, setText, stampNodeIds,
} from './htmlSourceEdit'

const doc = `<!doctype html>
<html>
<head><style>h1 { color: red }</style></head>
<body>
  <!-- hero -->
  <h1 class=big>Hello <b>big</b> world</h1>
  <p style='color:blue;margin:0'>A &amp; B</p>
  <script>document.title = "<p>"</script>
</body>
</html>`
// body 0, h1 1, b 2, p 3

describe('stampNodeIds', () => {
  it('marks body elements and leaves the head and scripts alone', () => {
    const out = stampNodeIds(doc)
    expect(out).toContain('<body data-library-node="0">')
    expect(out).toContain('<h1 data-library-node="1" class=big>')
    expect(out).toContain('<p data-library-node="3" style=')
    expect(out).toContain('<script>document.title = "<p>"</script>')
    expect(out.replace(/ data-library-node="\d+"/g, '')).toBe(doc)
  })

  it('treats an svg as one element', () => {
    expect(stampNodeIds('<svg><path d="M0 0"/></svg><p>x</p>'))
      .toBe('<svg data-library-node="0"><path d="M0 0"/></svg><p data-library-node="1">x</p>')
  })
})

describe('setStyles', () => {
  it('adds a style attribute and touches nothing else', () => {
    expect(setStyles(doc, 1, { color: '#fff' })?.source)
      .toBe(doc.replace('<h1 class=big>', '<h1 style="color: #fff" class=big>'))
  })

  it('replaces only the changed declaration', () => {
    expect(setStyles(doc, 3, { color: '#fff' })?.source)
      .toBe(doc.replace("style='color:blue;margin:0'", 'style="margin:0; color: #fff"'))
  })

  it('drops the attribute once it is empty', () => {
    expect(setStyles('<p id=a style="color:red">x</p>', 0, { color: null })?.source)
      .toBe('<p id=a>x</p>')
  })

  it('keeps semicolons inside urls, quotes and comments', () => {
    expect(mergeStyle('background:url(data:image/png;base64,AA);content:"a;b";/* x;y */top:0', { left: '1px' }))
      .toBe('background:url(data:image/png;base64,AA); content:"a;b"; /* x;y */top:0; left: 1px')
  })

  it('escapes what it writes', () => {
    const out = setStyles('<p>x</p>', 0, { 'font-family': '"A" onclick="x' })?.source
    expect(out).toBe('<p style="font-family: &quot;A&quot; onclick=&quot;x">x</p>')
  })
})

describe('setText', () => {
  it('edits one run and keeps the markup around it', () => {
    expect(setText(doc, 1, 1, ' world', ' <you> & me')?.source)
      .toBe(doc.replace('</b> world', '</b> &lt;you&gt; &amp; me'))
  })

  it('compares decoded text', () => {
    expect(setText(doc, 3, 0, 'A & B', 'C')?.source).toBe(doc.replace('A &amp; B', 'C'))
  })

  it('refuses text the source does not have', () => {
    expect(setText(doc, 3, 0, 'from a script', 'C')).toBeNull()
  })

  it('refuses when the text range swallows other markup', () => {
    // Stray table text is moved out of the table and merged by the parser.
    const table = '<div><table>x<tr><td>1</td></tr>y</table></div>'
    expect(setText(table, 0, 0, 'xy', 'z')).toBeNull()
  })
})

describe('structure', () => {
  const list = '<ul><li>a<li>b <i>c</i><li>d</ul>'
  // ul 0, li 1, li 2, i 3, li 4

  it('removes an element with an omitted end tag', () => {
    expect(removeNode(list, 2)).toEqual({ source: '<ul><li>a<li>d</ul>', selected: null })
  })

  it('duplicates and selects the copy', () => {
    expect(duplicateNode(list, 2))
      .toEqual({ source: '<ul><li>a<li>b <i>c</i><li>b <i>c</i><li>d</ul>', selected: 4 })
  })

  it('reorders in both directions and follows the element', () => {
    const down = reorderNode(list, 1, 1)
    expect(down).toEqual({ source: '<ul><li>b <i>c</i><li>a<li>d</ul>', selected: 3 })
    expect(reorderNode(down!.source, 3, -1)).toEqual({ source: list, selected: 1 })
  })

  it('stops at the ends and never moves the body', () => {
    expect(reorderNode(list, 1, -1)).toBeNull()
    expect(removeNode(doc, 0)).toBeNull()
  })
})
