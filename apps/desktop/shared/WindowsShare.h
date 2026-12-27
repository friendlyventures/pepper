#pragma once

// The only
// destination chooser here is Windows itself. No filesystem paths cross JS.
#include <shlobj.h>
#include <shobjidl.h>
#include <wincrypt.h>
#include <atomic>
#include <chrono>
#include <filesystem>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.ApplicationModel.DataTransfer.h>
#include <winrt/Windows.Storage.h>

#pragma comment(lib, "crypt32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "uuid.lib")

namespace WindowsShare {
namespace fs = std::filesystem;
using namespace winrt::Windows::ApplicationModel::DataTransfer;
using namespace winrt::Windows::Storage;
using namespace std::chrono_literals;

inline void require(bool ok) {
  if (!ok) throw winrt::hresult_invalid_argument();
}

inline fs::path root() {
  PWSTR local{};
  winrt::check_hresult(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &local));
  std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> release(local, CoTaskMemFree);
  auto path = fs::path(local) / L"PepperOutgoingShares";
  require(CreateDirectoryW(path.c_str(), nullptr) || GetLastError() == ERROR_ALREADY_EXISTS);
  auto attributes = GetFileAttributesW(path.c_str());
  require((attributes & FILE_ATTRIBUTE_DIRECTORY) && !(attributes & FILE_ATTRIBUTE_REPARSE_POINT));
  return path;
}

// Targets may read the files after the chooser has dismissed. Expire them
// independently of the app's UI, and reap leftovers after a process exit.
inline winrt::fire_and_forget cleanup(fs::path directory = {}, std::chrono::seconds delay = 1h) {
  try {
    if (!directory.empty()) {
      if (delay > 0s) co_await winrt::resume_after(delay);
      fs::remove_all(directory);
    } else {
      auto started = fs::file_time_type::clock::now();
      co_await winrt::resume_background();
      for (auto const &entry : fs::directory_iterator(root())) {
        auto name = entry.path().filename().wstring();
        if (name.size() != 38 || name.front() != L'{' || name.back() != L'}') continue;
        auto attr = GetFileAttributesW(entry.path().c_str());
        if (!(attr & FILE_ATTRIBUTE_DIRECTORY) || (attr & FILE_ATTRIBUTE_REPARSE_POINT)) continue;
        std::error_code ec;
        auto modified = entry.last_write_time(ec);
        auto now = fs::file_time_type::clock::now();
        if (!ec && modified < started) {
          cleanup(entry.path(), std::chrono::ceil<std::chrono::seconds>(modified + 1h - now));
        }
      }
    }
  } catch (...) { /* retry on next startup */ }
}

inline bool safeName(std::string const &name) {
  auto dash = name.find('-'), dot = name.find('.');
  if (name.size() > 32 || dash == name.npos || dot == name.npos || dot <= dash + 1 ||
      name.find_first_not_of("0123456789", dash + 1) != dot) return false;
  auto kind = name.substr(0, dash);
  if (kind != "file" && kind != "photo" && kind != "video" && kind != "voice") return false;
  for (auto extension : {"jpg", "jpeg", "png", "webp", "gif", "heic", "mp4", "mov",
                         "wav", "flac", "ogg", "mp3", "m4a", "pdf", "txt", "bin"}) {
    if (name.substr(dot + 1) == extension) return true;
  }
  return false;
}

struct Batch {
  std::string id;
  fs::path folder;
  std::vector<fs::path> paths;
  winrt::handle file;
  uint64_t position{}, total{};

  void append(std::string const &name, std::string const &payload, double offset, double size) {
    require(safeName(name) && !payload.empty() && payload.size() <= 5592408 &&
            payload.find('\0') == std::string::npos && offset >= 0 && offset <= size &&
            size <= 4294967296.0 && size == static_cast<uint64_t>(size));
    DWORD bytes{};
    auto decode = [&](BYTE *target) {
      winrt::check_bool(CryptStringToBinaryA(payload.data(), static_cast<DWORD>(payload.size()),
          CRYPT_STRING_BASE64 | CRYPT_STRING_STRICT, target, &bytes, nullptr, nullptr));
    };
    decode(nullptr);
    require(bytes && bytes <= (size ? 1048576u : 4194304u));
    std::vector<BYTE> buffer(bytes);
    decode(buffer.data());
    auto path = folder / name;
    if (offset == 0) {
      require(!file && (!size || bytes <= size));
      file = winrt::handle{CreateFileW(path.c_str(), GENERIC_WRITE | DELETE, 0, nullptr,
                                      CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr)};
      require(file.get() && file.get() != INVALID_HANDLE_VALUE);
      // Never leave a partially written attachment behind after a crash.
      FILE_DISPOSITION_INFO remove{TRUE};
      winrt::check_bool(SetFileInformationByHandle(file.get(), FileDispositionInfo, &remove, sizeof(remove)));
      paths.push_back(path);
      position = 0;
      total = size ? static_cast<uint64_t>(size) : bytes;
    }
    require(file && path == paths.back() && position == offset &&
            (!offset || total == size) && bytes <= total - position);
    DWORD written{};
    winrt::check_bool(WriteFile(file.get(), buffer.data(), bytes, &written, nullptr));
    require(written == bytes);
    position += written;
    if (position == total) {
      winrt::check_bool(FlushFileBuffers(file.get()));
      FILE_DISPOSITION_INFO keep{FALSE};
      winrt::check_bool(SetFileInformationByHandle(file.get(), FileDispositionInfo, &keep, sizeof(keep)));
      file = winrt::handle{};
      // Keep the Internet zone mark used by ordinary attachment downloads.
      winrt::handle zone{CreateFileW((path.wstring() + L":Zone.Identifier").c_str(),
          GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr)};
      constexpr char mark[] = "[ZoneTransfer]\r\nZoneId=3\r\n";
      winrt::check_bool(WriteFile(zone.get(), mark, sizeof(mark) - 1, &written, nullptr));
      require(written == sizeof(mark) - 1);
    }
  }
};

inline std::mutex lock;
inline Batch current;

// Called off the UI thread. At most one active export per app. A stale
// renderer cannot append to or discard a subsequent selection.
inline std::string stage(std::string const &action, std::string const &id, std::string const &name,
                         std::string const &data, double offset, double size) {
  std::scoped_lock guard(lock);
  if (action == "begin") {
    // A renderer reload can abandon an unfinished batch.
    if (!current.id.empty()) {
      auto old = current.folder;
      current = Batch{};
      fs::remove_all(old);
    }
    GUID guid{};
    winrt::check_hresult(CoCreateGuid(&guid));
    wchar_t key[39]{};
    require(StringFromGUID2(guid, key, 39) == 39);
    auto path = root() / key;
    winrt::check_bool(CreateDirectoryW(path.c_str(), nullptr));
    current.folder = path;
    current.id = winrt::to_string(std::wstring_view(key));
    return current.id;
  }
  require(!id.empty() && id == current.id);
  if (action == "abort") {
    auto path = current.folder;
    current = Batch{};
    fs::remove_all(path);
  } else {
    require(action == "append");
    try {
      current.append(name, data, offset, size);
    } catch (...) {
      auto path = current.folder;
      current = Batch{};
      fs::remove_all(path);
      throw;
    }
  }
  return {};
}

inline winrt::fire_and_forget provide(DataRequest request, std::wstring text, std::vector<fs::path> paths) {
  DataRequestDeferral deferred{nullptr};
  try {
    deferred = request.GetDeferral();
    auto items = winrt::single_threaded_vector<IStorageItem>();
    for (auto const &path : paths) {
      auto file = co_await StorageFile::GetFileFromPathAsync(path.wstring());
      items.Append(file.as<IStorageItem>());
    }
    auto package = request.Data();
    package.Properties().Title(L"Pepper");
    if (!text.empty()) package.SetText(text);
    if (items.Size()) package.SetStorageItems(items, true);
  } catch (...) {
    try { request.FailWithDisplayText(L"Couldn't share this selection."); } catch (...) {}
  }
  try { if (deferred) deferred.Complete(); } catch (...) {}
}

// Hold the manager through an asynchronous request. A dismissed picker
// must release the callback and its text even if it never requested data.
inline winrt::fire_and_forget expire(DataTransferManager manager, std::shared_ptr<winrt::event_token> ticket) {
  try {
    winrt::apartment_context ui;
    co_await winrt::resume_after(10s);
    co_await ui;
    if (ticket->value) manager.DataRequested(*ticket);
  } catch (...) {}
}

// Called on the window's UI thread. Only the request for this presentation
// can receive the selection, never an unrelated future Share invocation.
inline void present(HWND window, std::string const &id, std::string const &text) {
  require(window && GetForegroundWindow() == window && text.find('\0') == std::string::npos);
  std::scoped_lock guard(lock);
  require(!id.empty() && current.id == id && !current.file && (!current.paths.empty() || !text.empty()));
  auto factory = winrt::get_activation_factory<DataTransferManager, IDataTransferManagerInterop>();
  DataTransferManager manager{nullptr};
  winrt::check_hresult(factory->GetForWindow(window, winrt::guid_of<DataTransferManager>(), winrt::put_abi(manager)));
  auto ticket = std::make_shared<winrt::event_token>();
  static std::atomic<uint64_t> latest{};
  *ticket = manager.DataRequested([ticket, sequence = ++latest, when = GetTickCount64(),
                                   body = std::wstring(winrt::to_hstring(text).c_str()),
                                   paths = current.paths](DataTransferManager const &source, DataRequestedEventArgs const &args) {
    source.DataRequested(*ticket);
    *ticket = {};
    if (sequence == latest && GetTickCount64() - when < 10000) provide(args.Request(), body, paths);
  });
  auto status = factory->ShowShareUIForWindow(window);
  if (FAILED(status)) {
    manager.DataRequested(*ticket);
    winrt::throw_hresult(status);
  }
  expire(manager, ticket);
  cleanup(current.folder);
  current = Batch{};
}
} // namespace WindowsShare
