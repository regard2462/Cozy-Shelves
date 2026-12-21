// Cozy Shelves: DjVu books (scans, .djvu and .djv) as a fixed-layout book, after pdf.js of this folder: every page is a
// document with the picture of the page (drawn again for each zoom, sharp) and, when the file carries recognised text,
// an invisible layer of it over the picture, so that marking, search and read-aloud work as in a PDF.
const BASE_DPI = 96
const MAX_PIXELS = 16e6

/** Words in reading order → lines: { t, x, y, w, h }. A wide gap (a column, a table cell) begins a new one. */
export const linesOf = zones => {
    const lines = []
    let cur = null
    for (const z of zones) {
        const t = String(z.t ?? '').replace(/\s+/g, ' ').trim()
        if (!t || !(z.w > 0) || !(z.h > 0)) continue
        const mid = z.y + z.h / 2
        const same = cur && mid > cur.y && mid < cur.y + cur.h && z.x >= cur.x + cur.w - z.h * 0.5
            && z.x - (cur.x + cur.w) < Math.max(z.h, cur.h) * 2.5
        if (!same) { cur = { t, x: z.x, y: z.y, w: z.w, h: z.h }; lines.push(cur); continue }
        cur.t += ' ' + t
        const y1 = Math.max(cur.y + cur.h, z.y + z.h)
        cur.y = Math.min(cur.y, z.y); cur.h = y1 - cur.y; cur.w = z.x + z.w - cur.x
    }
    return lines
}

const escape = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])

export const makeDJVU = async file => {
    const worker = new Worker(new URL('./djvu-worker.js', import.meta.url), { type: 'module' })
    const waiting = new Map()
    let seq = 0, dead = null
    const fail = message => { dead = new Error(message); for (const w of waiting.values()) w.reject(dead); waiting.clear() }
    worker.onmessage = ({ data: { id, result, error } }) => {
        const w = waiting.get(id)
        waiting.delete(id)
        if (error != null) w?.reject(new Error(error)); else w?.resolve(result)
    }
    worker.onerror = e => { e.preventDefault?.(); fail('DjVu: ' + (e.message || 'decoder failed')) }
    const ask = (op, args = {}, transfer = []) => dead ? Promise.reject(dead) : new Promise((resolve, reject) => {
        const id = ++seq
        waiting.set(id, { resolve, reject })
        worker.postMessage({ id, op, ...args }, transfer)
    })

    let pages
    try {
        const bytes = await file.arrayBuffer();
        ({ pages } = await ask('open', { bytes }, [bytes]))
        if (!pages.length) throw new Error('DjVu: no pages')
    } catch (e) { worker.terminate(); throw e }

    const draw = async (index, dpi) => {
        // black and white scans are drawn without soft edges: up to three times as fine as asked for (as far as the scan
        // goes), then made smaller by the canvas
        const [w, h, native] = pages[index]
        const most = Math.sqrt(MAX_PIXELS * 1.5 / (w * h)) * BASE_DPI
        const fine = Math.max(dpi, Math.round(Math.min(dpi * 3, native || 300, most)))
        const { width, height, data } = await ask('render', { page: index, dpi: fine })
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0)
        if (fine < dpi * 1.2) return canvas
        const small = document.createElement('canvas')
        small.width = Math.max(1, Math.round(width * dpi / fine))
        small.height = Math.max(1, Math.round(height * dpi / fine))
        const g = small.getContext('2d')
        g.imageSmoothingQuality = 'high'
        g.drawImage(canvas, 0, 0, small.width, small.height)
        return small
    }
    const texts = new Map()
    const lines = index => {
        if (!texts.has(index)) texts.set(index, ask('text', { page: index, dpi: BASE_DPI }).then(({ zones }) => linesOf(zones)).catch(() => []))
        return texts.get(index)
    }

    let ruler = null
    const measure = (text, size) => {
        ruler ??= document.createElement('canvas').getContext('2d')
        ruler.font = `${size}px serif`
        return ruler.measureText(text).width
    }

    const onZoomOf = index => async ({ doc, scale }) => {
        // a page is drawn again on every zoom; only the newest one may fill it
        const token = doc.lesesaalRender = (doc.lesesaalRender || 0) + 1
        const dpr = globalThis.devicePixelRatio || 1
        const [w, h] = pages[index]
        const sharp = Math.min(scale * dpr, Math.sqrt(MAX_PIXELS / (w * h)))
        const canvas = await draw(index, Math.max(12, Math.round(BASE_DPI * sharp)))
        if (doc.lesesaalRender !== token) return
        canvas.imageRects = []
        canvas.pageIndex = index
        canvas.renderScale = sharp
        const zoom = scale * dpr
        doc.documentElement.style.transform = `scale(${1 / dpr})`
        doc.documentElement.style.transformOrigin = 'top left'
        canvas.style.width = `${w * zoom}px`
        canvas.style.height = `${h * zoom}px`
        doc.querySelector('#canvas').replaceChildren(doc.adoptNode(canvas))

        const layer = doc.querySelector('.textLayer')
        layer.dataset.lesesaal = 'rendering'
        const found = await lines(index)
        if (doc.lesesaalRender !== token) return
        Object.assign(layer.style, { width: `${w * zoom}px`, height: `${h * zoom}px` })
        layer.replaceChildren(...found.flatMap(l => {
            const span = doc.createElement('span'), size = l.h * zoom * 0.86
            span.textContent = l.t
            const natural = measure(l.t, size) || 1
            Object.assign(span.style, { left: `${l.x * zoom}px`, top: `${l.y * zoom}px`, fontSize: `${size}px`, transform: `scaleX(${l.w * zoom / natural})` })
            return [span, doc.createElement('br')]
        }))
        layer.dataset.lesesaal = 'done'
    }

    const urls = new Map()
    const book = { rendition: { layout: 'pre-paginated' }, metadata: {}, toc: [], pageCount: pages.length }
    book.sections = pages.map(([w, h], i) => ({
        id: i,
        size: 1000,
        load: () => {
            if (!urls.has(i)) urls.set(i, URL.createObjectURL(new Blob([`<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=${w}, height=${h}"><style>
html, body { margin: 0; padding: 0; }
#canvas canvas { display: block; }
.textLayer { position: absolute; inset: 0 auto auto 0; overflow: hidden; line-height: 1; font-family: serif; }
.textLayer span { position: absolute; white-space: pre; color: transparent; transform-origin: 0 0; cursor: text; }
.textLayer ::selection { background: rgba(60, 130, 220, .3); }
</style></head><body><div id="canvas"></div><div class="textLayer"></div></body></html>`], { type: 'text/html' })))
            return { src: urls.get(i), onZoom: onZoomOf(i) }
        },
        // the text of the page alone (the library's text sample, the full-text search)
        createDocument: async () => new DOMParser().parseFromString(
            `<!DOCTYPE html><html><body>${(await lines(i)).map(l => `<p>${escape(l.t)}</p>`).join('')}</body></html>`, 'text/html'),
    }))
    book.resolveHref = href => ({ index: Number(href) || 0 })
    book.splitTOCHref = href => [Number(href) || 0, null]
    book.getTOCFragment = doc => doc.documentElement
    book.getCover = async () => {
        const dpi = Math.max(24, Math.round(BASE_DPI * 900 / pages[0][1]))
        const canvas = await draw(0, dpi)
        return new Promise(resolve => canvas.toBlob(resolve))
    }
    book.destroy = () => {
        worker.terminate()
        fail('closed')
        for (const url of urls.values()) URL.revokeObjectURL(url)
    }
    return book
}
