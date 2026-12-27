export interface FittedDiagram {
  svg: string
  /** Width divided by height. */
  ratio: number
}

/** The enlarged copy's element id; only one is on the page at a time. */
const ENLARGED_ID = 'library-diagram-enlarged'

/** Copy a rendered diagram so that it fills whatever box it is put in. */
export function fitDiagram(source: SVGSVGElement): FittedDiagram {
  const svg = source.cloneNode(true) as SVGSVGElement
  let [, , width, height] = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  if (!(width > 0 && height > 0)) {
    width = parseFloat(svg.getAttribute('width') ?? '')
    height = parseFloat(svg.getAttribute('height') ?? '')
    if (width > 0 && height > 0) svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  }
  // Mermaid caps the width at the diagram's natural size, and PlantUML fixes
  // both sides and lets the drawing stretch.
  svg.style.maxWidth = 'none'
  svg.style.width = '100%'
  svg.style.height = '100%'
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  // Mermaid scopes styles and arrowheads by element id, so the copy needs
  // its own to survive the original being replaced.
  const markup = svg.outerHTML
  return {
    svg: svg.id ? markup.split(svg.id).join(ENLARGED_ID) : markup,
    ratio: width > 0 && height > 0 ? width / height : 4 / 3,
  }
}
