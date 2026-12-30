package com.friendlyventures.pepper.iroh

import android.graphics.SurfaceTexture
import android.opengl.EGL14.*
import android.opengl.EGLConfig
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES11Ext.GL_TEXTURE_EXTERNAL_OES
import android.opengl.GLES20.*
import android.view.Surface
import java.nio.ByteBuffer
import java.nio.ByteOrder

// Single EGL context owned by the encoder thread. Sample the latest camera
// texture directly into the encoder and optional preview, never CPU pixels.
// Camera output is upright. The local view alone mirrors the front lens.
internal class CameraGl(private val frames: SurfaceTexture) : AutoCloseable {
  private val display by lazy { eglGetDisplay(EGL_DEFAULT_DISPLAY) }
  private val config = arrayOfNulls<EGLConfig>(1)
  private var context = EGL_NO_CONTEXT
  private var target = EGL_NO_SURFACE
  private var preview = EGL_NO_SURFACE
  private var sink: VideoSink? = null
  private var program = 0
  private var texture = 0
  private val transform = FloatArray(16)
  private val positions = ByteBuffer.allocateDirect(32).order(ByteOrder.nativeOrder()).asFloatBuffer()
    .put(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f)).apply { rewind() }

  private fun initialize() {
    check(eglInitialize(display, null, 0, null, 0))
    val attrs = intArrayOf(EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8,
      EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_SURFACE_TYPE, EGL_WINDOW_BIT,
      EGLExt.EGL_RECORDABLE_ANDROID, 1, EGL_NONE)
    check(eglChooseConfig(display, attrs, 0, config, 0, 1, IntArray(1), 0))
    context = eglCreateContext(display, config[0], EGL_NO_CONTEXT,
      intArrayOf(EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE), 0)
    check(context != EGL_NO_CONTEXT)
  }

  private fun bind() {
    program = glCreateProgram()
    fun shader(type: Int, source: String) {
      val shader = glCreateShader(type)
      glShaderSource(shader, source)
      glCompileShader(shader)
      glAttachShader(program, shader)
      glDeleteShader(shader)
    }
    shader(GL_VERTEX_SHADER, """
      attribute vec2 position;
      uniform mat4 matrix;
      varying vec2 uv;
      void main() {
        gl_Position = vec4(position, 0., 1.);
        uv = (matrix * vec4((position + 1.) * 0.5, 0., 1.)).xy;
      }
    """)
    shader(GL_FRAGMENT_SHADER, """
      #extension GL_OES_EGL_image_external : require
      precision mediump float;
      varying vec2 uv;
      uniform samplerExternalOES camera;
      void main() { gl_FragColor = texture2D(camera, uv); }
    """.trimIndent())
    glBindAttribLocation(program, 0, "position")
    glLinkProgram(program)
    glUseProgram(program)
    glEnableVertexAttribArray(0)
    glVertexAttribPointer(0, 2, GL_FLOAT, false, 0, positions)
    val names = IntArray(1)
    glGenTextures(1, names, 0)
    texture = names[0]
    frames.attachToGLContext(texture)
    glBindTexture(GL_TEXTURE_EXTERNAL_OES, texture)
    glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MIN_FILTER, GL_LINEAR)
    glTexParameteri(GL_TEXTURE_EXTERNAL_OES, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
    check(glGetError() == GL_NO_ERROR)
  }

  private fun window(surface: Surface): EGLSurface {
    val value = eglCreateWindowSurface(display, config[0], surface, intArrayOf(EGL_NONE), 0)
    check(value != EGL_NO_SURFACE)
    return value
  }

  private fun draw(w: Int, h: Int) {
    glViewport(0, 0, w, h)
    glUniformMatrix4fv(glGetUniformLocation(program, "matrix"), 1, false, transform, 0)
    glDrawArrays(GL_TRIANGLE_STRIP, 0, 4)
    check(glGetError() == GL_NO_ERROR)
  }

  fun render(surface: Surface, local: VideoSink?, w: Int, h: Int, device: Int, front: Boolean, ns: Long,
             previewRotation: Int = device): Boolean {
    if (context == EGL_NO_CONTEXT) initialize()
    if (target == EGL_NO_SURFACE) target = window(surface)
    check(eglMakeCurrent(display, target, target, context))
    if (program == 0) bind()
    frames.updateTexImage()
    frames.getTransformMatrix(transform)
    CameraOrientation.adjust(transform, front, device)
    draw(w, h)
    check(EGLExt.eglPresentationTimeANDROID(display, target, ns))
    if (!eglSwapBuffers(display, target)) return false

    // A disappearing preview must never break the outgoing stream.
    if (local !== sink) detachPreview()
    if (local != null && local.surface.isValid) try {
      if (preview == EGL_NO_SURFACE) {
        preview = window(local.surface)
        sink = local
      }
      check(eglMakeCurrent(display, preview, preview, context))
      val dimensions = IntArray(2)
      check(eglQuerySurface(display, preview, EGL_WIDTH, dimensions, 0))
      check(eglQuerySurface(display, preview, EGL_HEIGHT, dimensions, 1))
      if (previewRotation != device) {
        frames.getTransformMatrix(transform)
        CameraOrientation.adjust(transform, front, previewRotation)
      }
      draw(dimensions[0], dimensions[1])
      check(eglSwapBuffers(display, preview))
      if ((previewRotation - device) % 180 == 0) local.frame(w, h, front)
      else local.frame(h, w, front)
    } catch (_: RuntimeException) { detachPreview() }
    return true
  }

  private fun detachPreview() {
    if (preview != EGL_NO_SURFACE) eglDestroySurface(display, preview)
    preview = EGL_NO_SURFACE
    sink = null
  }

  fun detachEncoder() {
    if (target == EGL_NO_SURFACE) return
    eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT)
    eglDestroySurface(display, target)
    target = EGL_NO_SURFACE
  }

  override fun close() {
    detachEncoder()
    detachPreview()
    if (context != EGL_NO_CONTEXT) {
      eglDestroyContext(display, context)
      eglReleaseThread()
      eglTerminate(display)
    }
  }
}
