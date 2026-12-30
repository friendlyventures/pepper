import ExpoModulesCore
import Foundation
import WidgetKit

public final class PepperWidgetsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PepperWidgets")

    AsyncFunction("update") { (json: String) throws in
      guard let file = WidgetPin.file else { throw CocoaError(.fileNoSuchFile) }
      do {
        guard try WidgetSnapshot.replace(json, at: file) else { return }
      } catch {
        // A failed replacement must not leave a different user's pins.
        try? WidgetSnapshot.clear(file)
        WidgetCenter.shared.reloadTimelines(ofKind: WidgetPin.kind)
        throw error
      }
      WidgetCenter.shared.reloadTimelines(ofKind: WidgetPin.kind)
    }
  }
}
