package com.cozyshelves.app

import android.os.Build
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * window.AndroidBooks in the page (docs/CONTRACTS.md, "Android-App"). Every method runs on the WebView's bridge
 * thread; what touches the activity is posted to the main thread. The folder picker answers through
 * window.__cozyshelvesWeb.androidFolder({ requestId, key, name }) (null for key and name when cancelled); the folder
 * listing answers through window.__cozyshelvesWeb.androidListing({ requestId, files }) (files null when unreadable).
 * Nothing here returns personal data: no paths, no account, no device identifiers.
 */
class BooksBridge(private val activity: MainActivity, private val folders: Folders) {
  // one listing at a time: a walk of a big SAF tree is slow and several at once only compete for the content provider
  private val lister = Executors.newSingleThreadExecutor { r -> Thread(r, "cozy-folder-list").apply { isDaemon = true } }

  @JavascriptInterface
  fun version(): String = BuildConfig.VERSION_NAME

  @JavascriptInterface
  fun info(): String = JSONObject()
    .put("version", BuildConfig.VERSION_NAME).put("versionCode", BuildConfig.VERSION_CODE)
    .put("sdk", Build.VERSION.SDK_INT).put("debug", BuildConfig.DEBUG).toString()

  /** The picked folders: [{ key, name, available }]. */
  @JavascriptInterface
  fun folders(): String {
    val arr = JSONArray()
    for (e in folders.all()) arr.put(JSONObject().put("key", e.key).put("name", e.name).put("available", folders.available(e.key)))
    return arr.toString()
  }

  @JavascriptInterface
  fun hasFolder(key: String): Boolean = folders.available(key)

  @JavascriptInterface
  fun folderName(key: String): String? = folders.get(key)?.name

  /** Opens the system's folder picker; the answer comes through androidFolder() with this request id. */
  @JavascriptInterface
  fun pickFolder(requestId: String) { activity.runOnUiThread { activity.pickFolder(requestId) } }

  @JavascriptInterface
  fun forgetFolder(key: String) { folders.forget(key) }

  /**
   * All files of the folder as JSON [{ relPath, name, size, mtime }], null when it cannot be read. Blocks the calling
   * (JavaScript) thread for the whole walk: kept for compatibility, the page uses listFilesAsync.
   */
  @JavascriptInterface
  fun listFiles(key: String): String? = folders.listJson(key)

  /** The same listing on a background thread; the answer comes through androidListing() with this request id. */
  @JavascriptInterface
  fun listFilesAsync(key: String, requestId: String) {
    try {
      lister.execute {
        val json = try { folders.listJson(key) } catch (e: Exception) { null }
        activity.deliverListing(requestId, json)
      }
    } catch (e: Exception) { activity.deliverListing(requestId, null) }
  }

  @JavascriptInterface
  fun keepScreenOn(on: Boolean) { activity.runOnUiThread { activity.keepScreenOn(on) } }

  /** "landscape" (the world) or "any" (the reader may turn with the phone). */
  @JavascriptInterface
  fun setOrientation(mode: String) { activity.runOnUiThread { activity.setOrientationMode(mode) } }

  @JavascriptInterface
  fun openExternal(url: String) { activity.runOnUiThread { activity.openExternal(url) } }

  @JavascriptInterface
  fun vibrate(ms: Int) { activity.vibrate(ms) }

  /** The page has drawn its first picture: the start screen goes. */
  @JavascriptInterface
  fun ready() { activity.runOnUiThread { activity.hideSplash() } }

  /** "Quit" in the menu: the app goes to the background (Android has no quit of its own). */
  @JavascriptInterface
  fun exit() { activity.runOnUiThread { activity.moveTaskToBack(true) } }
}
