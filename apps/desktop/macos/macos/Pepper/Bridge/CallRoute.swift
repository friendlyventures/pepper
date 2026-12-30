import AppKit
import CoreAudio

private struct OutputDevice {
  let id: AudioDeviceID
  let uid: String
  let name: String

  private static func address(_ selector: AudioObjectPropertySelector,
                              _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    .init(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
  }

  static func outputs() -> [Self] {
    var query = address(kAudioHardwarePropertyDevices)
    let system = AudioObjectID(kAudioObjectSystemObject)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &query, 0, nil, &size) == noErr,
          size > 0, size <= 65536, size.isMultiple(of: 4) else { return [] }
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / 4)
    guard AudioObjectGetPropertyData(system, &query, 0, nil, &size, &ids) == noErr else { return [] }
    return ids.compactMap { device in
      var streams = address(kAudioDevicePropertyStreams, kAudioDevicePropertyScopeOutput)
      var bytes: UInt32 = 0
      guard device != 0, AudioObjectGetPropertyDataSize(device, &streams, 0, nil, &bytes) == noErr, bytes > 0,
            let name = text(device, kAudioObjectPropertyName),
            let uid = text(device, kAudioDevicePropertyDeviceUID) else { return nil }
      return Self(id: device, uid: uid, name: name)
    }
  }

  private static func text(_ id: AudioDeviceID, _ property: AudioObjectPropertySelector) -> String? {
    var query = address(property)
    var text: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout.size(ofValue: text))
    guard AudioObjectGetPropertyData(id, &query, 0, nil, &size, &text) == noErr, let text else { return nil }
    return text.takeRetainedValue() as String
  }

  static func kind(_ id: AudioDeviceID) -> String {
    var query = address(kAudioDevicePropertyTransportType)
    var size: UInt32 = 4, transport: UInt32 = 0
    guard id != 0, AudioObjectGetPropertyData(id, &query, 0, nil, &size, &transport) == noErr else { return "other" }
    switch transport {
    case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return "bluetooth"
    case kAudioDeviceTransportTypeUSB, kAudioDeviceTransportTypeHDMI, kAudioDeviceTransportTypeDisplayPort: return "wired"
    case kAudioDeviceTransportTypeBuiltIn:
      query = address(kAudioDevicePropertyDataSource, kAudioDevicePropertyScopeOutput)
      var source: UInt32 = 0
      if AudioObjectGetPropertyData(id, &query, 0, nil, &size, &source) == noErr,
         source == 0x6864706e { return "wired" } // 'hdpn'
      return "speaker"
    default: return "other"
    }
  }
}

private final class OutputMenu: NSObject {
  private var menu: NSMenu?
  private var selected: Int?

  @MainActor func show(_ devices: [OutputDevice], current: AudioDeviceID) -> OutputDevice? {
    guard NSApp.isActive, let window = NSApp.keyWindow, let view = window.contentView, !devices.isEmpty else { return nil }
    let menu = NSMenu()
    self.menu = menu
    defer { self.menu = nil }
    for (index, device) in devices.enumerated() {
      let item = menu.addItem(withTitle: device.name, action: #selector(pick(_:)), keyEquivalent: "")
      item.target = self
      item.tag = index
      item.state = device.id == current ? .on : .off
    }
    let point = view.convert(window.mouseLocationOutsideOfEventStream, from: nil)
    let fallback = NSPoint(x: view.bounds.midX, y: view.bounds.midY)
    menu.popUp(positioning: nil, at: view.bounds.contains(point) ? point : fallback, in: view)
    return selected.map { devices[$0] }
  }

  @MainActor @objc private func pick(_ item: NSMenuItem) { selected = item.tag }
  @MainActor func cancel() { menu?.cancelTracking() }
}

extension PepperIroh {
  @objc(voiceAudioRoute:resolve:reject:)
  func voiceAudioRoute(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.withAudio(id) { _, io in
      guard let io else { resolve("other"); return }
      let device = PepperVoiceOutput(io)
      DispatchQueue.global(qos: .userInitiated).async { resolve(OutputDevice.kind(device)) }
    }
  }

  @objc(voiceChooseAudioRoute:resolve:reject:)
  func voiceChooseAudioRoute(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    voice.withAudio(id) { [voice] claim, io in
      guard let io, let claim, claim.dismissRoute == nil else { resolve(false); return }
      let current = PepperVoiceOutput(io)
      let menu = OutputMenu()
      claim.dismissRoute = { DispatchQueue.main.async { menu.cancel() } }
      DispatchQueue.global(qos: .userInitiated).async { [weak claim] in
        let devices = OutputDevice.outputs()
        DispatchQueue.main.async { [weak claim] in
          guard claim != nil else { resolve(false); return }
          let choice = menu.show(devices, current: current)
          voice.withAudio(id) { [weak claim] active, io in
            guard let claim, claim === active, let io else { resolve(false); return }
            claim.dismissRoute = nil
            guard let choice, OutputDevice.outputs().contains(where: { $0.id == choice.id && $0.uid == choice.uid })
              else { resolve(false); return }
            let ok = PepperVoiceChooseOutput(io, choice.id)
            if ok {
              DispatchQueue.main.async { CallTones.shared.selectOutput(voice.toneOwner, id: id, uid: choice.uid) }
            }
            resolve(ok)
          }
        }
      }
    }
  }
}
