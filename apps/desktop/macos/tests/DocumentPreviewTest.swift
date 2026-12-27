// xcrun swiftc macos/Pepper/Bridge/{AttachmentData,DocumentPreview}.swift \
//   tests/DocumentPreviewTest.swift -o /tmp/pepper-documents && /tmp/pepper-documents
import AppKit

@main
struct DocumentPreviewTest {
  @MainActor static func main() async throws {
    let data = Data("Packing list\nRain jacket".utf8)
    func stage(_ name: String, _ kind: String, _ bytes: Data) throws -> PreviewDocument {
      try PreviewDocument(name: name, kind: kind, size: bytes.count, encoded: bytes.base64EncodedString())
    }
    precondition((try? stage("book.epub", "epub", data)) == nil)
    precondition((try? stage("fake.pdf", "pdf", data)) == nil)
    precondition((try? stage("archive.zip", "text", data)) == nil)
    precondition((try? stage("notes.txt", "text", Data([0, 1]))) == nil)
    precondition((try? stage("notes.txt", "text", Data(repeating: 65, count: 1_048_577))) == nil)

    let document = try stage("notes.md", "text", data)
    defer { document.discard() }
    let attrs = try document.url.resourceValues(forKeys: [.quarantinePropertiesKey])
    let displayed = try Data(contentsOf: document.url)
    precondition(document.url.pathExtension == "txt" && attrs.quarantineProperties != nil && displayed == data)
    document.discard()
    precondition(!FileManager.default.fileExists(atPath: document.url.path))
  }
}
