// Windows Share must be invoked in the process owning the foreground HWND.
// Keep the HWND in the main process. Only staging runs on a Node worker.
#define NOMINMAX
#define BUILDING_NODE_EXTENSION
#define NAPI_VERSION 8
#include <windows.h>
#include <delayimp.h>
#include <node_api.h>
#include "../../shared/WindowsShare.h"

// As in node-gyp's win_delay_load_hook, resolve Node-API against the host.
static FARPROC WINAPI resolveNode(unsigned event, PDelayLoadInfo info) {
  if (event != dliNotePreLoadLibrary || _stricmp(info->szDll, "node.exe")) return nullptr;
  auto node = GetModuleHandleW(L"libnode.dll");
  return reinterpret_cast<FARPROC>(node ? node : GetModuleHandleW(nullptr));
}
decltype(__pfnDliNotifyHook2) __pfnDliNotifyHook2 = resolveNode;

namespace {
void check(napi_status status) {
  if (status != napi_ok) throw status;
}

std::string read(napi_env env, napi_value value) {
  size_t length{};
  check(napi_get_value_string_utf8(env, value, nullptr, 0, &length));
  std::string result(length, '\0');
  check(napi_get_value_string_utf8(env, value, result.data(), length + 1, nullptr));
  return result;
}

struct Work {
  napi_async_work work{};
  napi_deferred deferred{};
  std::string action, id, name, data, result;
  double offset{}, size{};
  bool success{};
};

constexpr char failure[] = "Could not prepare this selection for sharing.";

void execute(napi_env, void *opaque) {
  auto &job = *static_cast<Work *>(opaque);
  try {
    job.result = WindowsShare::stage(job.action, job.id, job.name, job.data, job.offset, job.size);
    job.success = true;
  } catch (...) {}
}

void complete(napi_env env, napi_status status, void *opaque) {
  std::unique_ptr<Work> job(static_cast<Work *>(opaque));
  napi_value value{}, error{};
  if (job->success && status == napi_ok) {
    napi_create_string_utf8(env, job->result.c_str(), NAPI_AUTO_LENGTH, &value);
    napi_resolve_deferred(env, job->deferred, value);
  } else {
    napi_create_string_utf8(env, failure, NAPI_AUTO_LENGTH, &value);
    napi_create_error(env, nullptr, value, &error);
    napi_reject_deferred(env, job->deferred, error);
  }
  napi_delete_async_work(env, job->work);
}

napi_value stage(napi_env env, napi_callback_info info) {
  try {
    napi_value args[6]{}, promise{}, resource{};
    size_t count = 6;
    check(napi_get_cb_info(env, info, &count, args, nullptr, nullptr));
    WindowsShare::require(count == 6);
    auto job = std::make_unique<Work>();
    job->action = read(env, args[0]);
    job->id = read(env, args[1]);
    job->name = read(env, args[2]);
    job->data = read(env, args[3]);
    check(napi_get_value_double(env, args[4], &job->offset));
    check(napi_get_value_double(env, args[5], &job->size));
    check(napi_create_promise(env, &job->deferred, &promise));
    check(napi_create_string_utf8(env, "share", NAPI_AUTO_LENGTH, &resource));
    check(napi_create_async_work(env, nullptr, resource, execute, complete, job.get(), &job->work));
    auto status = napi_queue_async_work(env, job->work);
    if (status != napi_ok) napi_delete_async_work(env, job->work);
    check(status);
    job.release();
    return promise;
  } catch (...) {
    napi_throw_error(env, nullptr, failure);
    return nullptr;
  }
}

// Only the main process can supply a path here. It stages a fixed-name,
// Internet-zone copy for the user's explicit choice of reader.
napi_value openDocumentWith(napi_env env, napi_callback_info info) {
  try {
    napi_value args[2]{};
    size_t count = 2;
    uint64_t window{};
    bool valid{};
    check(napi_get_cb_info(env, info, &count, args, nullptr, nullptr));
    WindowsShare::require(count == 2);
    check(napi_get_value_bigint_uint64(env, args[0], &window, &valid));
    auto hwnd = reinterpret_cast<HWND>(window);
    WindowsShare::require(valid && hwnd && GetForegroundWindow() == hwnd);
    auto file = winrt::to_hstring(read(env, args[1]));
    OPENASINFO options{file.c_str(), nullptr, OAIF_EXEC};
    auto result = SHOpenWithDialog(hwnd, &options);
    if (result != HRESULT_FROM_WIN32(ERROR_CANCELLED)) winrt::check_hresult(result);
  } catch (...) {
    napi_throw_error(env, nullptr, "Could not choose an app.");
  }
  return nullptr;
}

napi_value present(napi_env env, napi_callback_info info) {
  try {
    napi_value args[3]{};
    size_t count = 3;
    uint64_t window{};
    bool valid{};
    check(napi_get_cb_info(env, info, &count, args, nullptr, nullptr));
    WindowsShare::require(count == 3);
    check(napi_get_value_bigint_uint64(env, args[0], &window, &valid));
    WindowsShare::require(valid);
    WindowsShare::present(reinterpret_cast<HWND>(window), read(env, args[1]), read(env, args[2]));
  } catch (...) {
    napi_throw_error(env, nullptr, "Could not open Windows Share.");
  }
  return nullptr;
}
} // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor methods[] = {
    {"stage", nullptr, stage, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"present", nullptr, present, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"openDocumentWith", nullptr, openDocumentWith, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, std::size(methods), methods);
  WindowsShare::cleanup();
  return exports;
}
