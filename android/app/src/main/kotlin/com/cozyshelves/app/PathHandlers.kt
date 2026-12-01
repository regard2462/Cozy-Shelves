package com.cozyshelves.app

import android.content.Context
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.FileInputStream
import java.io.FilterInputStream
import java.io.InputStream

/**
 * Serves /books/<key>/<relPath> of https://appassets.androidplatform.net out of the picked folders (Folders.open).
 * WebViewAssetLoader's PathHandler only sees the path, so MainActivity asks handleRequest() with the request's Range
 * header: a media element or a ranged fetch gets "206 Partial Content" with just the bytes it asked for, a big PDF or
 * audio file is not read whole. Without a Range header the answer is the whole file, as before.
 */
class BooksPathHandler(private val folders: Folders) : WebViewAssetLoader.PathHandler {
  override fun handle(path: String): WebResourceResponse = handleRequest(path, null)

  fun handleRequest(path: String, rangeHeader: String?): WebResourceResponse {
    val slash = path.indexOf('/')
    if (slash <= 0 || slash == path.length - 1) return notFound()
    val opened = folders.open(path.substring(0, slash), path.substring(slash + 1)) ?: return notFound()
    val size = opened.size
    val headers = HashMap<String, String>()
    headers["Cache-Control"] = "no-store"
    headers["X-Content-Type-Options"] = "nosniff"
    // the size is only trusted when the provider reported one: ranges need it, and "Content-Length: 0" for an unknown
    // size would cut the file off
    if (size <= 0) return WebResourceResponse(opened.mime, null, 200, "OK", headers, opened.stream)
    headers["Accept-Ranges"] = "bytes"
    val range = parseRange(rangeHeader, size)
    if (range == null) {
      headers["Content-Length"] = size.toString()
      return WebResourceResponse(opened.mime, null, 200, "OK", headers, opened.stream)
    }
    if (range === UNSATISFIABLE) {
      try { opened.stream.close() } catch (_: Exception) {}
      headers["Content-Range"] = "bytes */$size"
      headers["Content-Length"] = "0"
      return WebResourceResponse(opened.mime, null, 416, "Range Not Satisfiable", headers, ByteArrayInputStream(ByteArray(0)))
    }
    val (first, last) = range
    val length = last - first + 1
    val stream = try { slice(opened.stream, first, length) } catch (e: Exception) {
      try { opened.stream.close() } catch (_: Exception) {}
      return notFound()
    }
    headers["Content-Range"] = "bytes $first-$last/$size"
    headers["Content-Length"] = length.toString()
    return WebResourceResponse(opened.mime, null, 206, "Partial Content", headers, stream)
  }

  private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))

  companion object {
    private val UNSATISFIABLE = Pair(-1L, -1L)

    /**
     * "bytes=a-b", "bytes=a-" or "bytes=-n" for a file of `size` bytes → the inclusive (first, last); null for no or an
     * unusable header (the whole file is served: several ranges, other units, garbage), UNSATISFIABLE when it lies behind the end.
     */
    internal fun parseRange(header: String?, size: Long): Pair<Long, Long>? {
      if (header == null) return null
      val h = header.trim()
      if (!h.startsWith("bytes=", ignoreCase = true)) return null
      val spec = h.substring(6).trim()
      if (spec.contains(',')) return null
      val dash = spec.indexOf('-')
      if (dash < 0) return null
      val a = spec.substring(0, dash).trim()
      val b = spec.substring(dash + 1).trim()
      try {
        if (a.isEmpty()) {
          // suffix: the last n bytes
          val n = b.toLong()
          if (n <= 0) return UNSATISFIABLE
          return Pair((size - n).coerceAtLeast(0L), size - 1)
        }
        val first = a.toLong()
        if (first < 0) return null
        if (first >= size) return UNSATISFIABLE
        val last = if (b.isEmpty()) size - 1 else minOf(b.toLong(), size - 1)
        if (last < first) return null
        return Pair(first, last)
      } catch (_: NumberFormatException) { return null }
    }

    /** The bytes [first, first+length) of the stream: it is advanced to `first` and ended after `length` bytes. */
    internal fun slice(stream: InputStream, first: Long, length: Long): InputStream {
      var left = first
      // a file descriptor stream seeks, a pipe skips by reading
      if (left > 0 && stream is FileInputStream) {
        try { stream.channel.position(left); left = 0 } catch (_: Exception) {}
      }
      val buf = ByteArray(8192)
      while (left > 0) {
        val n = stream.skip(left)
        if (n > 0) { left -= n; continue }
        val r = stream.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
        if (r < 0) throw java.io.EOFException("range starts behind the end")
        left -= r
      }
      return LimitedInputStream(stream, length)
    }
  }
}

/** The first `limit` bytes of the stream; closing it closes the stream. */
private class LimitedInputStream(input: InputStream, private var left: Long) : FilterInputStream(input) {
  override fun read(): Int {
    if (left <= 0) return -1
    val b = super.read()
    if (b >= 0) left--
    return b
  }

  override fun read(b: ByteArray, off: Int, len: Int): Int {
    if (left <= 0) return -1
    val n = super.read(b, off, minOf(len.toLong(), left).toInt())
    if (n > 0) left -= n
    return n
  }

  override fun skip(n: Long): Long {
    val k = super.skip(minOf(n, left))
    if (k > 0) left -= k
    return k
  }

  override fun available(): Int = minOf(super.available().toLong(), left).toInt()
  override fun markSupported() = false
}

/**
 * The web build in the assets (/assets/web/…), with the types the page depends on: the stock handler guesses them
 * from the name and answers "text/plain" for what it does not know, which a module script or a WebAssembly stream
 * refuses.
 */
class WebAssetsHandler(context: Context) : WebViewAssetLoader.PathHandler {
  private val inner = WebViewAssetLoader.AssetsPathHandler(context)

  override fun handle(path: String): WebResourceResponse? {
    val response = inner.handle(path) ?: return null
    val ext = path.substringAfterLast('/').substringAfterLast('.', "").lowercase()
    MIME[ext]?.let { response.mimeType = it }
    return response
  }

  companion object {
    private val MIME = mapOf(
      "html" to "text/html", "htm" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css",
      "json" to "application/json", "webmanifest" to "application/manifest+json", "wasm" to "application/wasm",
      "woff2" to "font/woff2", "woff" to "font/woff", "ttf" to "font/ttf", "otf" to "font/otf", "svg" to "image/svg+xml",
      "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "webp" to "image/webp", "txt" to "text/plain",
      "md" to "text/markdown", "bcmap" to "application/octet-stream", "pfb" to "application/octet-stream", "xml" to "application/xml",
    )
  }
}
