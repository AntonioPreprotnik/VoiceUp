package com.antoniopreprotnik.voiceup.ui

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.SurfaceTexture
import android.os.Handler
import android.os.Looper
import android.view.TextureView
import org.webrtc.EglBase
import org.webrtc.EglRenderer
import org.webrtc.GlRectDrawer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import java.util.concurrent.CountDownLatch

/**
 * Draws the PC's screen (S11.3 video). A TextureView, unlike WebRTC's SurfaceViewRenderer, follows
 * Compose's scale and offset, which the local pinch-zoom needs. [onSize] gets the frame size on the
 * main thread whenever it changes.
 */
@SuppressLint("ViewConstructor") // Made only from code (ScreenViewer), never inflated from XML.
class ScreenRenderer(
    context: Context,
    egl: EglBase.Context,
    private val onSize: (width: Int, height: Int) -> Unit,
) : TextureView(context),
    VideoSink,
    TextureView.SurfaceTextureListener {
    private val renderer = EglRenderer("VoiceUpScreen")
    private val main = Handler(Looper.getMainLooper())

    @Volatile private var lastWidth = 0

    @Volatile private var lastHeight = 0

    init {
        renderer.init(egl, EglBase.CONFIG_PLAIN, GlRectDrawer())
        surfaceTextureListener = this
    }

    override fun onFrame(frame: VideoFrame) {
        val width = frame.rotatedWidth
        val height = frame.rotatedHeight
        if (width != lastWidth || height != lastHeight) {
            lastWidth = width
            lastHeight = height
            main.post { onSize(width, height) }
        }
        renderer.onFrame(frame)
    }

    override fun onSurfaceTextureAvailable(
        surface: SurfaceTexture,
        width: Int,
        height: Int,
    ) {
        renderer.createEglSurface(surface)
    }

    override fun onSurfaceTextureSizeChanged(
        surface: SurfaceTexture,
        width: Int,
        height: Int,
    ) = Unit

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        // The texture may only go once the renderer has let go of it.
        val released = CountDownLatch(1)
        renderer.releaseEglSurface { released.countDown() }
        released.await()
        return true
    }

    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit

    fun release() {
        renderer.release()
    }
}
