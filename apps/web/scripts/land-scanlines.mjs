// Offline only. Pass Natural Earth's ne_110m_land.geojson as the first argument.
// https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
// A scanline stores alternating start/end longitudes in tenths of a degree.
// This keeps the public domain land data small and avoids a GIS runtime on the LP.
import { readFile, writeFile } from 'node:fs/promises'

const { features } = JSON.parse(await readFile(process.argv[2], 'utf8'))
const lines = Array.from({ length: 240 }, (_, row) => {
  const y = 90 - ((row + 0.5) * 180) / 240
  const crossings = []
  for (const { geometry } of features) {
    if (geometry.type !== 'Polygon') throw new Error('Expected polygons')
    for (const ring of geometry.coordinates) {
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = ring[i - 1]
        const [c, d] = ring[i]
        if (b > y !== d > y) crossings.push(Math.round(10 * (a + ((c - a) * (y - b)) / (d - b))))
      }
    }
  }
  if (crossings.length % 2) throw new Error('Unclosed polygon')
  return crossings.sort((a, b) => a - b)
})
await writeFile(
  new URL('../src/components/lp/land.json', import.meta.url),
  '[\n' + lines.map((line) => '  ' + JSON.stringify(line)).join(',\n') + '\n]\n',
)
