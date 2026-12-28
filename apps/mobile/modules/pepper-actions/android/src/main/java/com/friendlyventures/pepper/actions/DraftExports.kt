package com.friendlyventures.pepper.actions

import android.content.Context
import android.net.Uri
import android.util.Base64
import expo.modules.kotlin.AppContext
import java.io.File
import java.io.InputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal data class DraftSource(
  val file: File, val width: Int, val height: Int, val filename: String?,
  val durationMs: Long? = null, val videoBitrate: Int? = null, val hdr: Boolean = false,
  val alpha: Boolean = false, val audio: MovieTracks.Audio = MovieTracks.Audio.ABSENT,
  val motion: MotionPhoto.Clip? = null
) {
  fun metadata(id: String): Map<String, Any> = buildMap {
    put("id", id)
    put("width", width)
    put("height", height)
    put("originalAvailable", filename != null)
    put("hdr", hdr)
    put("motionAvailable", motion != null)
    if (durationMs != null) {
      put("durationMs", durationMs)
      put("previewUri", Uri.fromFile(file).toString())
      if (audio == MovieTracks.Audio.HIDDEN) put("previewMuted", true)
      videoBitrate?.let { put("sourceVideoBitrate", it) }
    } else put("hasAlpha", alpha)
  }
}

internal class ExportPlan(source: DraftSource, options: Map<String, Any?>) {
  val quality = options["quality"]
  val width = (options["width"] as Number).toInt()
  val height = (options["height"] as Number).toInt()
  val maxBytes = (options["maxBytes"] as Number).let {
    val bytes = it.toLong()
    require(bytes.toDouble() == it.toDouble() && bytes in 1L..MAX_ORIGINAL)
    bytes
  }
  val jpegQuality = ((options["jpegQuality"] as Number).toDouble() * 100 + 0.5).toInt()
  val videoBitrate = (options["videoBitrate"] as Number).toInt()
  val audioBitrate = (options["audioBitrate"] as Number).toInt()
  val includeMotion = options["includeMotion"] == true
  val includeHDR = options["includeHDR"] == true && quality == "high" && source.hdr &&
    source.durationMs != null && maxBytes > 4 * MIB

  init {
    require(quality in listOf("high", "standard", "dataSaver"))
    if (includeMotion) {
      require(source.motion != null && source.durationMs == null && !source.alpha)
      require(maxBytes > 384 * 1024 && videoBitrate in 1..6_000_000 && audioBitrate in 1..128_000)
    }
    require(width in 1..source.width && height in 1..source.height)
    if (source.durationMs == null) {
      require(maxOf(width, height) <= 2560 && jpegQuality in 1..100 && maxBytes <= 8L * MIB)
    } else {
      require(maxOf(width, height) <= 1920 && minOf(width, height) <= 1080)
      require(videoBitrate in 1..6_000_000 && audioBitrate in 1..128_000)
    }
  }
}

private const val MIB = 1024 * 1024

// URI grants need only last for selection. Only the UI's temporary preview
// knows its file URI. Uploads always own independent, opaque snapshots.
internal object DraftExports {
  private val sources = ConcurrentHashMap<String, DraftSource>()
  private val jobs = ConcurrentHashMap<String, Job>()
  private val encoder = Mutex()

  private fun directory(context: Context) = File(context.noBackupFilesDir, "media-drafts").apply {
    check(isDirectory || mkdir() || isDirectory)
  }

  fun clearAbandoned(context: Context, started: Long) {
    directory(context).listFiles()?.forEach { if (it.isFile && it.lastModified() < started) it.delete() }
  }

  fun cancel(id: String) { jobs[id]?.cancel() }

  fun release(id: String) {
    val source = sources.remove(id) ?: return
    cancel(id)
    source.file.delete()
  }

  fun discard(item: Map<String, Any>) {
    val id = (item["source"] as? Map<*, *>)?.get("id") as? String ?: return
    release(id)
  }

  // A cloud provider can return a one-shot pipe with no trustworthy length.
  internal suspend fun copySnapshot(input: InputStream, file: File, limit: Long = MAX_ORIGINAL) {
    require(limit in 1L..MAX_ORIGINAL)
    val buffer = ByteArray(128 * 1024)
    file.outputStream().buffered().use { output ->
      var total = 0L
      var checkSpaceAt = 0L
      while (true) {
        currentCoroutineContext().ensureActive()
        val length = input.read(buffer)
        if (length < 0) break
        if (total >= checkSpaceAt) {
          check(file.usableSpace > 64L * MIB)
          checkSpaceAt = total + 8L * MIB
        }
        total += length
        require(length > 0 && total <= limit)
        output.write(buffer, 0, length)
      }
      require(total > 0)
    }
  }

  suspend fun sharedMovie(context: Context, input: InputStream, loop: Boolean): Map<String, Any>? {
    val file = File.createTempFile("shared-", ".mp4", directory(context))
    try {
      copySnapshot(input, file)
      return MovieAttachment.prepare(context, file, loop)
    } finally { file.delete() }
  }

  suspend fun select(context: Context, input: InputStream, allowClips: Boolean, library: Boolean): Map<String, Any> {
    val id = UUID.randomUUID().toString()
    val file = File(directory(context), id)
    check(file.createNewFile())
    try {
      copySnapshot(input, file)
      val (source, preview) = PhotoJPEG.preview(file, library, allowClips) ?: run {
        require(allowClips)
        MovieAttachment.preview(file, library)
      }
      currentCoroutineContext().ensureActive()
      sources[id] = source
      return preview + ("source" to source.metadata(id))
    } finally {
      if (!sources.containsKey(id)) file.delete()
    }
  }

  suspend fun export(context: AppContext, id: String, options: Map<String, Any?>?): Map<String, Any> {
    var staged: File? = null
    try {
      return withContext(Dispatchers.IO) {
        check(jobs.putIfAbsent(id, coroutineContext.job) == null)
        try {
          encoder.withLock {
            val source = checkNotNull(sources[id])
            val app = checkNotNull(context.reactContext)
            val output = if (options == null) source.file else File.createTempFile("export-", ".mp4", directory(app))
            try {
              val fields = if (options == null) {
                mapOf("kind" to "file", "name" to checkNotNull(source.filename))
              } else {
                val plan = ExportPlan(source, options)
                if (source.durationMs == null) check(output.usableSpace > plan.maxBytes + 32L * MIB)
                when {
                  plan.includeMotion -> MotionPhoto.export(app, source, plan, output)
                  source.durationMs == null -> PhotoJPEG.export(source, plan, output)
                  else -> MovieAttachment.export(app, source, plan, output)
                }
              }
              ensureActive()
              val size = output.length()
              require(size > 0)
              val result = if (size <= 4 * MIB) {
                fields + ("jpeg" to Base64.encodeToString(output.readBytes(), Base64.NO_WRAP))
              } else {
                val target = newUpload(context)
                check(!target.exists())
                staged = target
                if (options == null) {
                  check(output.usableSpace > size + 64L * MIB)
                  output.inputStream().use { copySnapshot(it, target, size) }
                } else check(output.renameTo(target))
                fields + mapOf("jpeg" to "", "localFileId" to target.name, "size" to size)
              }
              ensureActive()
              if (options == null) result + ("size" to size) else result
            } finally {
              if (options != null) output.delete()
            }
          }
        } finally { jobs.remove(id) }
      }
    } catch (failure: Throwable) {
      staged?.delete()
      throw failure
    }
  }
}
