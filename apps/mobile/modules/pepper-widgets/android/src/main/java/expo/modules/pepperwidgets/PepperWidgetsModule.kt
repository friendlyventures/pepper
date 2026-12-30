package expo.modules.pepperwidgets

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PepperWidgetsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PepperWidgets")

    AsyncFunction("update") { snapshot: String ->
      val context = checkNotNull(appContext.reactContext).applicationContext
      Pins.replace(context, snapshot)
    }
  }
}
