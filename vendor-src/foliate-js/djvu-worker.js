// Cozy Shelves: decodes DjVu pages off the main thread (djvu.js). djvu-rs (MIT, WebAssembly) lies beside foliate's
// other vendor files in vendor/djvu/ (build/vendor.js and build/web.js copy it there from npm).
//   { id, op: 'open', bytes }            → { pages: [[width, height, dpi of the scan], …] }, the sizes at BASE_DPI
//   { id, op: 'render', page, dpi }      → { width, height, data } (RGBA, transferred)
//   { id, op: 'text', page, dpi }        → { zones: [{ t, x, y, w, h }] } in pixels at that dpi
import init, * as djvu from './vendor/djvu/djvu_rs.js'

const BASE_DPI = 96
let doc = null

const withPage = (index, fn) => { const p = doc.page(index); try { return fn(p) } finally { p.free() } }

const ops = {
    async open({ bytes }) {
        await init()
        doc = djvu.WasmDocument.from_bytes(new Uint8Array(bytes))
        const pages = []
        for (let i = 0; i < doc.page_count(); i++) {
            try { pages.push(withPage(i, p => [p.width_at(BASE_DPI), p.height_at(BASE_DPI), p.dpi()])) }
            catch { pages.push(pages[pages.length - 1] ?? [800, 1100, 300]) }   // (a broken page keeps its place)
        }
        return { pages }
    },
    render({ page, dpi }) {
        return withPage(page, p => {
            const data = p.render(dpi)
            return { width: p.width_at(dpi), height: p.height_at(dpi), data }
        })
    },
    text({ page, dpi }) {
        return withPage(page, p => {
            const json = p.text_zones_json(dpi)
            return { zones: json ? JSON.parse(json) : [] }
        })
    },
}

self.onmessage = async ({ data }) => {
    try {
        const result = await ops[data.op](data)
        self.postMessage({ id: data.id, result }, result.data ? [result.data.buffer] : [])
    } catch (e) { self.postMessage({ id: data.id, error: String(e?.message ?? e) }) }
}
