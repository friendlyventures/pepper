package com.friendlyventures.pepper.actions

import android.animation.ValueAnimator
import android.app.Dialog
import android.content.Context
import android.graphics.PointF
import android.os.Build
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.animation.DecelerateInterpolator
import android.view.animation.LinearInterpolator
import android.widget.EditText
import android.widget.PopupMenu
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.uimanager.events.NativeGestureUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class PepperActionsModule : Module() {
  private val downloads = DocumentDownloads()
  private val voice = VoiceMessages {
    (appContext.reactContext as? ReactContext)?.lifecycleState == LifecycleState.RESUMED
  }
  private val shares = IncomingShare
  private val selectionShare = SelectionShare()
  private var browser: (() -> Unit)? = null
  private val context get() = requireNotNull(appContext.reactContext)
  private val pastes = mutableMapOf<Int, ImagePaste>()

  private fun showVoiceRates(tag: Int, rate: Double, promise: Promise) {
    val anchor = appContext.findView<android.view.View>(tag)
    if (anchor == null || !anchor.isShown || !anchor.isAttachedToWindow) {
      promise.resolve(0.0)
      return
    }
    val popup = PopupMenu(anchor.context, anchor, Gravity.END)
    voiceRates.forEachIndexed { index, value ->
      popup.menu.add(0, index + 1, index, value.toString().removeSuffix(".0") + "×")
    }
    popup.menu.setGroupCheckable(0, true, true)
    popup.menu.findItem(voiceRates.indexOf(rate) + 1)?.isChecked = true
    var selected = 0.0
    popup.setOnMenuItemClickListener { item ->
      selected = voiceRates[item.itemId - 1]
      true
    }
    popup.setOnDismissListener { promise.resolve(selected) }
    popup.show()
  }

  private fun showItemMenu(tag: Int, label: String, icon: Int, muted: Boolean? = null, onDismiss: (Int) -> Unit) {
    val anchor = appContext.findView<android.view.View>(tag)
    if (anchor == null || !anchor.isShown || !anchor.isAttachedToWindow) {
      onDismiss(0)
      return
    }
    // Resolve after dismissal. The action can move or remove the anchor.
    val popup = androidx.appcompat.widget.PopupMenu(anchor.context, anchor, Gravity.CENTER_HORIZONTAL)
    var selected = 0
    popup.menu.add(0, 1, 0, label).setIcon(icon)
    if (muted != null) {
      popup.menu.add(0, 2, 1, if (muted) "Unmute" else "Mute…")
        .setIcon(if (muted) R.drawable.pepper_bell else R.drawable.pepper_mute)
    }
    popup.setForceShowIcon(true)
    popup.setOnMenuItemClickListener { selected = it.itemId; true }
    popup.setOnDismissListener { onDismiss(selected) }
    anchor.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
    popup.show()
  }

  override fun definition() = ModuleDefinition {
    Name("PepperActions")
    OnCreate {
      val app = context.applicationContext
      appContext.mainQueue.launch(Dispatchers.IO) { MediaAttachment.clearAbandonedCaptures(app) }
    }
    AsyncFunction("setNavigationBarDark") { dark: Boolean ->
      appContext.currentActivity?.window?.let { window ->
        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = !dark
      }
    }.runOnQueue(Queues.MAIN)
    Function("uses24HourClock") { android.text.format.DateFormat.is24HourFormat(context) }
    AsyncFunction("openInAppBrowser") { url: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing || activity.isDestroyed || browser != null ||
        (context as? ReactContext)?.lifecycleState != LifecycleState.RESUMED || !isBrowserLink(url)) {
        promise.reject("ERR_BROWSER", "Can’t open this link right now.", null)
      } else {
        val menu = openBrowserTab(activity, url)
        if (menu == null) promise.resolve(false)
        else browser = {
          menu.cancel()
          promise.resolve(true)
        }
      }
    }.runOnQueue(Queues.MAIN)
    // A tab runs in the browser's activity. Resume on return to Pepper even
    // when the browser was minimized or the activity changed on rotation.
    OnActivityEntersForeground {
      val pending = browser
      browser = null
      pending?.invoke()
    }
    AsyncFunction("canPlayHdrVideo") Coroutine { width: Int, height: Int ->
      val display = withContext(Dispatchers.Main) { appContext.currentActivity?.window?.decorView?.display }
      withContext(Dispatchers.Default) { canPlayHdrVideo(display, width, height) }
    }
    Events("onImagePaste", "onTextPaste", "onVoiceEnd", "onShare", "onAssistantRequest")
    OnNewIntent { _ ->
      if (AssistantRequests.hasPending()) sendEvent("onAssistantRequest", emptyMap<String, Any>())
      if (shares.hasPending()) sendEvent("onShare", emptyMap<String, Any>())
    }
    AsyncFunction("takeAssistantRequest") { AssistantRequests.take(context) }.runOnQueue(Queues.MAIN)
    AsyncFunction("pendingShare") Coroutine { ->
      withContext(Dispatchers.Main) { shares.pending(appContext) }
    }
    AsyncFunction("finishShare") { id: String -> shares.finish(id) }.runOnQueue(Queues.MAIN)
    AsyncFunction("beginSelectionShare") Coroutine { ->
      withContext(Dispatchers.IO) { selectionShare.begin(context) }
    }
    AsyncFunction("writeSelectionShare") Coroutine { id: String, name: String, mime: String, base64: String, offset: Double, size: Double ->
      withContext(Dispatchers.IO) { selectionShare.write(id, name, mime, base64, offset, size) }
    }
    AsyncFunction("presentSelectionShare") Coroutine { id: String, text: String ->
      selectionShare.present(appContext, id, text)
    }
    AsyncFunction("abortSelectionShare") Coroutine { id: String ->
      withContext(Dispatchers.IO) { selectionShare.abort(id) }
    }
    AsyncFunction("syncShareTargets") Coroutine { accountId: String, targets: List<ShareTarget> ->
      withContext(Dispatchers.Main) {
        AssistantRequests.bind(accountId)
        shares.bind(accountId)
      }
      withContext(Dispatchers.IO) { ShareShortcuts.sync(context, accountId, targets) }
    }
    AsyncFunction("donateShare") { accountId: String, peer: String -> ShareShortcuts.used(context, accountId, peer) }
    AsyncFunction("clearShareTargets") Coroutine { ->
      withContext(Dispatchers.Main) {
        AssistantRequests.bind(null)
        shares.bind(null)
      }
      withContext(Dispatchers.IO) { ShareShortcuts.sync(context, null, emptyList()) }
    }
    AsyncFunction("prepareCameraCapture") Coroutine { uri: String, video: Boolean ->
      withContext(Dispatchers.IO) { MediaAttachment.capture(context, uri, video) }
    }
    AsyncFunction("exportDraftMedia") Coroutine { id: String, options: Map<String, Any?> ->
      DraftExports.export(appContext, id, options)
    }
    AsyncFunction("prepareOriginalFile") Coroutine { id: String ->
      DraftExports.export(appContext, id, null)
    }
    AsyncFunction("cancelDraftExport") { id: String -> DraftExports.cancel(id) }
    AsyncFunction("releaseDraftMedia") Coroutine { id: String ->
      withContext(Dispatchers.IO) { DraftExports.release(id) }
    }
    AsyncFunction("pickFile") Coroutine { -> pickFile(appContext) }
    AsyncFunction("pickOriginal") Coroutine { -> pickFile(appContext, originals = true) }
    AsyncFunction("readLarge") Coroutine { id: String, offset: Double, length: Double ->
      withContext(Dispatchers.IO) { readLarge(appContext, id, offset, length) }
    }
    AsyncFunction("releaseLarge") Coroutine { id: String ->
      withContext(Dispatchers.IO) { releaseLarge(appContext, id) }
    }
    AsyncFunction("pruneLarge") Coroutine { keep: List<String> ->
      withContext(Dispatchers.IO) { pruneLarge(appContext, keep) }
    }
    AsyncFunction("beginLarge") Coroutine { name: String, size: Double ->
      withContext(Dispatchers.IO) { downloads.begin(appContext, name, size) }
    }
    AsyncFunction("writeLarge") Coroutine { id: String, offset: Double, data: String ->
      withContext(Dispatchers.IO) { downloads.write(id, offset, data) }
    }
    AsyncFunction("finishLarge") Coroutine { id: String -> downloads.finish(appContext, id) }
    AsyncFunction("abortLarge") Coroutine { id: String ->
      withContext(Dispatchers.IO) { downloads.abort(id) }
    }
    AsyncFunction("saveAttachment") Coroutine { name: String, jpeg: String -> saveAttachment(appContext, name, jpeg) }
    AsyncFunction("previewDocument") Coroutine { name: String, data: String -> previewDocument(appContext, name, data) }
    AsyncFunction("startVoice") { voice.start() }
    AsyncFunction("stopVoice") { voice.finish() }
    AsyncFunction("cancelVoice") { voice.cancel() }
    AsyncFunction("pauseRecording") { voice.pauseRecording() }
    AsyncFunction("resumeRecording") { voice.resumeRecording() }
    AsyncFunction("recordingLevel") { voice.recordingLevel() }
    AsyncFunction("playVoice") { jpeg: String, id: Int ->
      voice.play(jpeg) { sendEvent("onVoiceEnd", mapOf("id" to id)) }
    }
    AsyncFunction("stopPlayback") { voice.stopPlayback() }
    AsyncFunction("pausePlayback") { voice.pause() }
    AsyncFunction("resumePlayback") { voice.resume() }
    AsyncFunction("playbackPosition") { voice.position() }
    AsyncFunction("seekPlayback") { ms: Double -> voice.seek(ms) }
    AsyncFunction("setPlaybackRate") { rate: Double -> voice.rate(rate) }
    AsyncFunction("showVoiceRates") { tag: Int, rate: Double, promise: Promise ->
      showVoiceRates(tag, rate, promise)
    }.runOnQueue(Queues.MAIN)
    OnActivityEntersBackground { voice.background() }
    OnDestroy { voice.cancel(); voice.stopPlayback(); downloads.clear() }
    AsyncFunction("copyMedia") Coroutine { base64: String, kind: String -> copyMedia(appContext, base64, kind) }
    AsyncFunction("savePhoto") Coroutine { jpeg: String -> savePhoto(appContext, jpeg) }
    AsyncFunction("showChatMenu") { tag: Int, pinned: Boolean, muted: Boolean?, promise: Promise ->
      showItemMenu(tag, if (pinned) "Unpin" else "Pin", if (pinned) R.drawable.pepper_unpin else R.drawable.pepper_pin, muted) {
        promise.resolve(when (it) { 1 -> "pin"; 2 -> "mute"; else -> null })
      }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showMuteChoices") { title: String, options: List<String>, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing || activity.isDestroyed ||
        (context as? ReactContext)?.lifecycleState != LifecycleState.RESUMED) {
        promise.resolve(-1)
        return@AsyncFunction
      }
      var selected = -1
      android.app.AlertDialog.Builder(activity)
        .setTitle(title)
        .setItems(options.toTypedArray()) { _, index -> selected = index }
        .setNegativeButton(android.R.string.cancel, null)
        .setOnDismissListener { promise.resolve(selected) }
        .show()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showInChatMenu") { tag: Int, promise: Promise ->
      showItemMenu(tag, "Show in Chat", R.drawable.pepper_chat) { promise.resolve(it == 1) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("resumeComposer") { tag: Int ->
      val editor = appContext.findView<android.view.View>(tag) as? EditText ?: return@AsyncFunction false
      val window = appContext.currentActivity?.window ?: return@AsyncFunction false
      // After an embedded picker selection EditText may already be focused
      // while the IME is hidden. Focus alone won't request another show.
      editor.postOnAnimation {
        if (editor.isAttachedToWindow && editor.hasFocus()) {
          WindowCompat.getInsetsController(window, editor).show(WindowInsetsCompat.Type.ime())
        }
      }
      true
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("setImagePaste") { tag: Int, enabled: Boolean ->
      pastes.remove(tag)?.detach()
      if (!enabled) return@AsyncFunction true
      val editor = appContext.findView<android.view.View>(tag) as? EditText ?: return@AsyncFunction false
      pastes[tag] = ImagePaste(editor, appContext.mainQueue, { text ->
        sendEvent("onTextPaste", mapOf("tag" to tag, "text" to text))
      }) { images, skipped ->
        sendEvent("onImagePaste", mapOf("tag" to tag, "images" to images, "skipped" to skipped))
      }
      true
    }.runOnQueue(Queues.MAIN)
    View(MessageActionsView::class) {
      GroupView<MessageActionsView> {}
      Prop("body") { view: MessageActionsView, value: String -> view.body = value }
      Prop("mediaCopyLabel") { view: MessageActionsView, value: String -> view.mediaCopyLabel = value }
      Prop("copyLinks") { view: MessageActionsView, value: List<MessageLinkRange> -> view.copyLinks = value }
      Prop("copyOnly") { view: MessageActionsView, value: Boolean -> view.copyOnly = value }
      Prop("canCopyText") { view: MessageActionsView, value: Boolean -> view.canCopyText = value }
      Prop("mine") { view: MessageActionsView, value: String -> view.mine = value }
      Prop("outgoing") { view: MessageActionsView, value: Boolean -> view.outgoing = value }
      Prop("accountId") { view: MessageActionsView, value: String -> view.accountId = value }
      Prop("mineAll") { view: MessageActionsView, value: List<String>? -> view.mineAll = value }
      Prop("choices") { view: MessageActionsView, value: List<String> -> view.choices = value }
      Prop("canReply") { view: MessageActionsView, value: Boolean -> view.canReply = value }
      Prop("canForward") { view: MessageActionsView, value: Boolean -> view.canForward = value }
      Prop("canSelect") { view: MessageActionsView, value: Boolean -> view.canSelect = value }
      Prop("selectAlbumCount") { view: MessageActionsView, value: Int -> view.selectAlbumCount = value }
      Prop("canEdit") { view: MessageActionsView, value: Boolean -> view.canEdit = value }
      Prop("canDelete") { view: MessageActionsView, value: Boolean -> view.canDelete = value }
      Prop("canRetry") { view: MessageActionsView, value: Boolean -> view.canRetry = value }
      Prop("canRemovePreview") { view: MessageActionsView, value: Boolean -> view.canRemovePreview = value }
      Prop("menuColors") { view: MessageActionsView, value: Map<String, String> -> view.menuColors = value }
      Events("onAction")
    }
    Constant("maxPlayableVideoBytes") { MAX_ORIGINAL.toDouble() }
    Constant("hasMessageDust") { true }
    Constant("hasMessageSelection") { true }
    Constant("hasGalleryPhoto") { android.os.Build.VERSION.SDK_INT >= 34 }
    View(GalleryPhotoView::class) {
      Events("onPhotoLoad", "onPhotoError")
      Prop("source") { view: GalleryPhotoView, value: String? -> view.setSource(value) }
      Prop("active") { view: GalleryPhotoView, value: Boolean -> view.setActive(value) }
    }
    View(MessageDustView::class) {
      AsyncFunction("capture") { view: MessageDustView, tag: Int -> view.capture(tag) }
      AsyncFunction("finish") { view: MessageDustView, success: Boolean -> view.finish(success) }
    }
    View(ContactMenuView::class) {
      Events("onContactAction")
    }
    View(PhotoMenuView::class) {
      Events("onPhotoMenu")
      Prop("menuButton") { view: PhotoMenuView, value: Boolean -> view.menuButton = value }
      Prop("canOpen") { view: PhotoMenuView, value: Boolean -> view.isEnabled = value }
      Prop("showInChat") { view: PhotoMenuView, value: Boolean -> view.showInChat = value }
      Prop("photoActions") { view: PhotoMenuView, value: Boolean -> view.photoActions = value }
      Prop("saved") { view: PhotoMenuView, value: Boolean -> view.saved = value }
    }
    View(PhotoGrid::class) {
      Events("onPhoto")
      Prop("videos") { view: PhotoGrid, enabled: Boolean -> view.videos = enabled }
      Prop("capacity") { view: PhotoGrid, count: Int -> view.capacity = count.coerceIn(0, 6) }
      Prop("removed") { view: PhotoGrid, ids: List<String> -> view.removePicks(ids) }
      Prop("closing") { view: PhotoGrid, closing: Boolean -> view.closing = closing }
      Prop("gridExpanded") { view: PhotoGrid, expanded: Boolean -> view.gridExpanded = expanded }
      Prop("expand") { view: PhotoGrid, expand: Int -> view.expand = expand }
    }
  }
}

class ContactMenuView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onContactAction by EventDispatcher()
  private val popup = PopupMenu(context, this, Gravity.END).apply {
    menu.add("Add contact").setOnMenuItemClickListener {
      onContactAction(mapOf("action" to "add"))
      true
    }
    menu.add("Share contact").setOnMenuItemClickListener {
      onContactAction(mapOf("action" to "share"))
      true
    }
  }

  init {
    val attrs = context.obtainStyledAttributes(intArrayOf(android.R.attr.selectableItemBackground))
    foreground = attrs.getDrawable(0)
    attrs.recycle()
    setOnClickListener { popup.show() }
  }

  override fun onDetachedFromWindow() {
    popup.dismiss()
    super.onDetachedFromWindow()
  }
}

class MessageLinkRange : Record {
  @Field val start = 0
  @Field val length = 0
  @Field val href = ""
  @Field val preview = false
}

class MessageActionsView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onAction by EventDispatcher()
  private var popup: Dialog? = null
  var copyLinks = emptyList<MessageLinkRange>()
  var copyOnly = false
  var canCopyText = true
  private var press: PointF? = null
  var mediaCopyLabel = ""
    set(value) {
      if (field != value) popup?.dismiss()
      field = value
    }
  var body = ""
    set(value) {
      if (field != value) popup?.dismiss()
      field = value
    }
  var mine = ""
  var mineAll: List<String>? = null
  val selectedReactions: List<String>
    get() = mineAll ?: listOfNotNull(mine.takeIf { it.isNotEmpty() })
  var outgoing = false
  var accountId = ""
    set(value) {
      if (field != value) popup?.dismiss()
      field = value
    }
  var choices = emptyList<String>()
  var canReply = false
  var canForward = false
  var canSelect = false
    set(value) {
      if (field && !value) popup?.dismiss()
      field = value
    }
  var selectAlbumCount = 0
    set(value) {
      if (field != value) popup?.dismiss()
      field = value
    }
  var canEdit = false
    set(value) {
      if (field && !value) popup?.dismiss()
      field = value
    }
  var canRetry = false
  var canDelete = false
    set(value) {
      if (field && !value) popup?.dismiss()
      field = value
    }
  var menuColors = emptyMap<String, String>()
    set(value) {
      if (field != value) popup?.dismiss()
      field = value
    }
  var canRemovePreview = false
    set(value) {
      if (field && !value) popup?.dismiss()
      field = value
    }
  private var pressing = false

  private fun releasePress() {
    if (!pressing) return
    pressing = false
    animate().scaleX(1f).scaleY(1f).setDuration(150).setInterpolator(DecelerateInterpolator())
  }

  // Child views may own the touch stream. Observe it without intercepting
  // taps on a quoted message or a scroll that cancels the hold.
  private val hold = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent) = true
    override fun onShowPress(e: MotionEvent) {
      if (!isAttachedToWindow || popup != null || maxOf(width, height) == 0) return
      if (Build.VERSION.SDK_INT >= 26 && !ValueAnimator.areAnimatorsEnabled()) return
      pressing = true
      // Contract by a consistent distance. Limit vertical travel for a tall
      // paragraph and keep the system's long-press timeout, including TalkBack.
      val side = maxOf(width.toFloat(), height / 2f, 1f)
      val scale = (1f - 15f * resources.displayMetrics.density / side).coerceAtLeast(0.7f)
      val duration = (ViewConfiguration.getLongPressTimeout() - ViewConfiguration.getTapTimeout())
        .coerceIn(1, 300).toLong()
      animate().scaleX(scale).scaleY(scale).setDuration(duration).setInterpolator(LinearInterpolator())
    }
    override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
      releasePress()
      return false
    }
    override fun onLongPress(e: MotionEvent) {
      if (!isAttachedToWindow || popup != null) return
      // The hold won. Cancel pending parent pans and nested link or quote taps
      // before the finger can slide toward an action.
      parent?.requestDisallowInterceptTouchEvent(true)
      NativeGestureUtil.notifyNativeGestureStarted(this@MessageActionsView, e)
      // Only a finger hold has a point. TalkBack may open the same menu
      // without a gesture and must never reuse the previous target.
      press = PointF(e.x, e.y)
      try { performLongClick() } finally { press = null }
    }
  })

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    hold.onTouchEvent(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> releasePress()
    }
    if (popup != null && (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL)) {
      NativeGestureUtil.notifyNativeGestureEnded(this, event)
    }
    return super.dispatchTouchEvent(event)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    // Gesture Handler sends cancellation directly here when a pan wins,
    // bypassing dispatchTouchEvent and withholding the remaining moves/up.
    if (event.actionMasked == MotionEvent.ACTION_CANCEL) {
      hold.onTouchEvent(event)
      releasePress()
    }
    return isEnabled
  }

  init {
    // Album cards fan out and slide past the bubble during a swipe.
    clipChildren = false
    clipToPadding = false

    // Use native long-click for both touch and TalkBack, including haptics.
    setOnLongClickListener {
      if (isAttachedToWindow && popup == null) {
        val pressedScale = scaleX
        // Measure the popup in normal screen coordinates, then start its
        // floating preview at the same scale the finger was holding.
        pressing = false
        animate().cancel()
        scaleX = 1f
        scaleY = 1f
        val activity = appContext.currentActivity
        if (activity != null && !activity.isFinishing && !activity.isDestroyed) {
          popup = MessageMenu(this, press).show(activity, pressedScale) { popup = null }
        }
      }
      true
    }
  }

  fun react(emoji: String) {
    onAction(mapOf("action" to "react", "emoji" to emoji))
  }

  fun select(action: String, href: String? = null) {
    popup?.dismiss()
    onAction(if (href == null) mapOf("action" to action) else mapOf("action" to action, "href" to href))
  }

  override fun onDetachedFromWindow() {
    pressing = false
    animate().cancel()
    scaleX = 1f
    scaleY = 1f
    // Cancel the detector's pending callbacks before the list recycles the row.
    val cancel = MotionEvent.obtain(0, 0, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
    hold.onTouchEvent(cancel)
    cancel.recycle()
    popup?.dismiss()
    super.onDetachedFromWindow()
  }
}
