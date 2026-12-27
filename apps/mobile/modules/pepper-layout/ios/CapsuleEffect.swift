import ExpoModulesCore
import SwiftUI

// Blur the foreground (avatar, title and glass rim) as a single composited
// layer. A UIVisualEffectView would blur the messages behind it instead.
final class CapsuleEffect: ExpoView {
  private let content = UIView()
  private lazy var host = UIHostingController(rootView: CapsuleContent(content: content))

  var progress: Double = 0 {
    didSet {
      if progress != oldValue { host.rootView.progress = progress }
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    host.view.backgroundColor = .clear
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(host.view)
  }

  override func mountChildComponentView(_ child: UIView, index: Int) {
    content.insertSubview(child, at: index)
  }

  override func unmountChildComponentView(_ child: UIView, index: Int) {
    child.removeFromSuperview()
  }
}

private struct CapsuleContent: SwiftUI.View {
  let content: UIView
  var progress: Double = 0

  var body: some SwiftUI.View {
    CapsuleSource(content: content)
      .ignoresSafeArea()
      .blur(radius: 4 * progress)
      .opacity(1 - progress)
  }
}

private struct CapsuleSource: UIViewRepresentable {
  let content: UIView
  func makeUIView(context: Context) -> UIView { content }
  func updateUIView(_ uiView: UIView, context: Context) {}
}
