package com.transparevoice.transparevoice

import android.content.ContentValues
import android.content.Intent
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.nio.ByteBuffer
import kotlin.concurrent.thread

class MainActivity : FlutterActivity() {
    private lateinit var channel: MethodChannel

    override fun configureFlutterEngine(engine: FlutterEngine) {
        super.configureFlutterEngine(engine)
        channel = MethodChannel(engine.dartExecutor.binaryMessenger, "transparevoice")
        channel.setMethodCallHandler { call, result ->
            // read the share intent on the main thread, then do file IO in the background
            val shared = if (call.method == "takeSharedFiles") takeSharedUris() else emptyList()
            thread {
                try {
                    val r: Any? = when (call.method) {
                        "takeSharedFiles" -> shared.mapIndexed { n, uri -> copyToCache(uri, n) }
                        "extractAudio" -> extractAudio(call.argument<String>("path")!!)
                        "saveToMusic" -> saveToMusic(call.argument<String>("path")!!)
                        "openUrl" -> startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(call.argument<String>("url")!!))).let { null }
                        else -> return@thread runOnUiThread { result.notImplemented() }
                    }
                    runOnUiThread { result.success(r) }
                } catch (e: Exception) {
                    runOnUiThread { result.error("ERR", e.message, null) }
                }
            }
        }
    }

    // app already open and the user shares again from WhatsApp
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        channel.invokeMethod("shareReceived", null)
    }

    // keeps the order the sharing app sent them in
    private fun takeSharedUris(): List<Uri> {
        val i = intent ?: return emptyList()
        val uris: List<Uri> = when (i.action) {
            Intent.ACTION_SEND -> listOfNotNull(
                if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else @Suppress("DEPRECATION") i.getParcelableExtra(Intent.EXTRA_STREAM))
            Intent.ACTION_SEND_MULTIPLE ->
                (if (Build.VERSION.SDK_INT >= 33) i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else @Suppress("DEPRECATION") i.getParcelableArrayListExtra(Intent.EXTRA_STREAM)) ?: emptyList()
            else -> return emptyList()
        }
        intent = Intent() // consume it so a rotation/restart doesn't transcribe the same files twice
        return uris
    }

    private fun copyToCache(uri: Uri, n: Int): String {
        var name = "shared"
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0)?.let { n -> name = n }
        }
        // the name comes from another app: keep only the last path segment so it can't escape the cache dir
        // one folder per file so two shares with the same name don't overwrite each other
        val out = File(File(cacheDir, "shared/$n").apply { mkdirs() }, File(name).name)
        contentResolver.openInputStream(uri)!!.use { input -> out.outputStream().use { input.copyTo(it) } }
        return out.path
    }

    // Copies the audio track out of a video without re-encoding, so it takes seconds even for long videos.
    private fun extractAudio(path: String): String {
        val ex = MediaExtractor()
        try {
            ex.setDataSource(path)
            val track = (0 until ex.trackCount).firstOrNull {
                ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw Exception("الفيديو ما فيه صوت")
            val fmt = ex.getTrackFormat(track)
            val mime = fmt.getString(MediaFormat.KEY_MIME)
            // shortcut: only AAC (almost every mp4/WhatsApp video) and Opus/Vorbis are copied; other codecs would need FFmpeg to re-encode
            val (muxFormat, ext) = when (mime) {
                MediaFormat.MIMETYPE_AUDIO_AAC -> MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4 to "m4a"
                MediaFormat.MIMETYPE_AUDIO_OPUS, MediaFormat.MIMETYPE_AUDIO_VORBIS -> MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM to "webm"
                else -> throw Exception("نوع الصوت بالفيديو ($mime) مش مدعوم")
            }
            val out = File(cacheDir, File(path).nameWithoutExtension + "." + ext)
            val mux = MediaMuxer(out.path, muxFormat)
            try {
                val dst = mux.addTrack(fmt)
                mux.start()
                ex.selectTrack(track)
                val size = if (fmt.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) fmt.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE) else 1 shl 20
                val buf = ByteBuffer.allocate(size)
                val info = MediaCodec.BufferInfo()
                while (true) {
                    info.size = ex.readSampleData(buf, 0)
                    if (info.size < 0) break
                    info.offset = 0
                    info.presentationTimeUs = ex.sampleTime
                    info.flags = if (ex.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                    mux.writeSampleData(dst, buf, info)
                    ex.advance()
                }
                mux.stop()
            } finally {
                mux.release()
            }
            return out.path
        } finally {
            ex.release()
        }
    }

    // Saves into Music/TranspareVoice so it shows up in the phone's music/files apps. Needs Android 10+ (minSdk 29).
    private fun saveToMusic(path: String): String {
        val f = File(path)
        val values = ContentValues().apply {
            put(MediaStore.Audio.Media.DISPLAY_NAME, f.name)
            put(MediaStore.Audio.Media.MIME_TYPE, if (f.extension == "m4a") "audio/mp4" else "audio/webm")
            put(MediaStore.Audio.Media.RELATIVE_PATH, Environment.DIRECTORY_MUSIC + "/TranspareVoice")
        }
        val uri = contentResolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw Exception("ما قدرت أحفظ الملف")
        contentResolver.openOutputStream(uri)!!.use { o -> f.inputStream().use { it.copyTo(o) } }
        return "Music/TranspareVoice/${f.name}"
    }
}
