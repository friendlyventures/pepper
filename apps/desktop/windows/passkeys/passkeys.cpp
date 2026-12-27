// One ceremony per process. Only stdin and stdout carry credentials.
#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <wincrypt.h>
#include ".sdk/webauthn.h"
#undef GetObject // wingdi.h macro conflicts with IJsonValue::GetObject
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>
#include <algorithm>
#include <bit>
#include <charconv>
#include <iostream>
#include <memory>
#include <string>
#include <string_view>
#include <type_traits>
#include <utility>
#include <vector>

namespace {
using namespace winrt::Windows::Data::Json;
using Bytes = std::vector<BYTE>;
constexpr wchar_t rpId[] = L"peppermessenger.com";
constexpr DWORD timeoutMs = 120000; // Return before Electron's 125-second process deadline.
constexpr auto invalid = "ERR_PASSKEY_INVALID";
constexpr auto unavailable = "ERR_PASSKEY_UNAVAILABLE";
constexpr auto wrongNode = "ERR_PASSKEY_NODE";
constexpr auto cancelled = "ERR_PASSKEY_CANCELLED";
constexpr auto timedOut = "ERR_PASSKEY_TIMEOUT";

void require(bool valid, const char* error = invalid) {
    if (!valid) throw error;
}

// The structure versions advance independently. Cap newer runtimes at the
// latest layout in the pinned Microsoft header.
struct Versions { DWORD make, get; };
constexpr Versions versions(DWORD api) {
    if (api >= WEBAUTHN_API_VERSION_9) return {9, 9};
    if (api >= WEBAUTHN_API_VERSION_8) return {8, 8};
    if (api >= WEBAUTHN_API_VERSION_7) return {7, 7};
    if (api >= WEBAUTHN_API_VERSION_6) return {6, 6};
    if (api >= WEBAUTHN_API_VERSION_4) return {5, 6};
    if (api >= WEBAUTHN_API_VERSION_3) return {4, 5};
    return {3, 4};
}

// One process owns the DLL for exactly one request. Do not import v9 entry
// points at load time or the default picker would fail on older systems.
class WebAuthn {
    HMODULE dll = LoadLibraryExW(L"webauthn.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    template<class T> T load(const char* name) const {
        return dll ? std::bit_cast<T>(GetProcAddress(dll, name)) : nullptr;
    }
public:
    WebAuthn() = default;
    WebAuthn(const WebAuthn&) = delete;
    WebAuthn& operator=(const WebAuthn&) = delete;
    ~WebAuthn() { if (dll) FreeLibrary(dll); }

    const decltype(&WebAuthNGetApiVersionNumber) apiVersion =
        load<decltype(apiVersion)>("WebAuthNGetApiVersionNumber");
    const DWORD api = apiVersion ? apiVersion() : 0;
    const decltype(&WebAuthNGetAuthenticatorList) list =
        load<decltype(list)>("WebAuthNGetAuthenticatorList");
    const decltype(&WebAuthNFreeAuthenticatorList) freeList =
        load<decltype(freeList)>("WebAuthNFreeAuthenticatorList");
    const decltype(&WebAuthNAuthenticatorMakeCredential) make =
        load<decltype(make)>("WebAuthNAuthenticatorMakeCredential");
    const decltype(&WebAuthNFreeCredentialAttestation) freeAttestation =
        load<decltype(freeAttestation)>("WebAuthNFreeCredentialAttestation");
    const decltype(&WebAuthNAuthenticatorGetAssertion) get =
        load<decltype(get)>("WebAuthNAuthenticatorGetAssertion");
    const decltype(&WebAuthNFreeAssertion) freeAssertion =
        load<decltype(freeAssertion)>("WebAuthNFreeAssertion");
};

std::string encode(const BYTE* data, DWORD size) {
    require(data && size, unavailable);
    constexpr DWORD flags = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
    DWORD length = 0;
    require(CryptBinaryToStringA(data, size, flags, nullptr, &length) != FALSE, unavailable);
    std::string result(length, '\0');
    require(CryptBinaryToStringA(data, size, flags, result.data(), &length) != FALSE, unavailable);
    result.resize(length);
    std::replace(result.begin(), result.end(), '+', '-');
    std::replace(result.begin(), result.end(), '/', '_');
    while (result.ends_with('=')) result.pop_back();
    return result;
}

Bytes decode(const std::string& text) {
    require(!text.empty() && text.size() <= 32768 && text.size() % 4 != 1);
    auto base64 = text;
    std::replace(base64.begin(), base64.end(), '-', '+');
    std::replace(base64.begin(), base64.end(), '_', '/');
    while (base64.size() % 4) base64 += '=';
    DWORD length = static_cast<DWORD>(base64.size());
    Bytes bytes(length);
    require(CryptStringToBinaryA(base64.data(), length, CRYPT_STRING_BASE64,
                                 bytes.data(), &length, nullptr, nullptr) != FALSE);
    require(length && encode(bytes.data(), length) == text); // canonical unpadded base64url
    bytes.resize(length);
    return bytes;
}

// All nodes use one RP. Validate the node half of the 64-byte handle before
// showing registration UI and before returning an assertion to Electron.
bool belongsTo(const std::string& node, const BYTE* handle, DWORD length) {
    if (!handle || node.size() != 64 || length != 64) return false;
    constexpr char hex[] = "0123456789abcdef";
    for (size_t i = 0; i < 32; ++i) {
        if (node[2*i] != hex[handle[i] >> 4] || node[2*i + 1] != hex[handle[i] & 15]) return false;
    }
    return true;
}

struct Request {
    std::string node;
    std::string clientJSON;
    std::string challenge;
    std::string providerKey;
    Bytes providerId;
    Bytes userId;
    winrt::hstring name, displayName;

    bool creating() const { return !userId.empty(); }
};

Request parse(const JsonObject& input) {
    Request request;
    request.node = winrt::to_string(input.GetNamedString(L"nodeId"));
    require(request.node.size() == 64 && request.node.find_first_not_of("0123456789abcdef") == std::string::npos);
    const auto action = input.GetNamedString(L"action");
    const auto raw = input.GetNamedString(L"options");
    require(winrt::to_string(raw).size() <= 32768);
    const auto options = JsonObject::Parse(raw);
    const auto challenge = winrt::to_string(options.GetNamedString(L"challenge"));
    require(decode(challenge).size() >= 16);
    request.challenge = challenge;
    if (input.HasKey(L"providerId")) {
        request.providerKey = winrt::to_string(input.GetNamedString(L"providerId"));
        require(request.providerKey.size() == 43 && decode(request.providerKey).size() == 32);
    }
    if (action == L"create") {
        require(options.GetNamedObject(L"rp").GetNamedString(L"id") == rpId);
        require(!options.HasKey(L"excludeCredentials") || !options.GetNamedArray(L"excludeCredentials").Size());
        bool es256 = false;
        for (const auto& entry : options.GetNamedArray(L"pubKeyCredParams")) {
            const auto param = entry.GetObject();
            if (param.GetNamedString(L"type") == L"public-key" && param.GetNamedNumber(L"alg") == -7)
                es256 = true;
        }
        require(es256);
        const auto user = options.GetNamedObject(L"user");
        request.name = user.GetNamedString(L"name");
        request.displayName = user.GetNamedString(L"displayName");
        require(!request.name.empty() && !request.displayName.empty());
        require(std::wstring_view(request.name).find(L'\0') == std::wstring_view::npos
                && std::wstring_view(request.displayName).find(L'\0') == std::wstring_view::npos);
        request.userId = decode(winrt::to_string(user.GetNamedString(L"id")));
        require(belongsTo(request.node, request.userId.data(), static_cast<DWORD>(request.userId.size())));
    } else {
        require(action == L"get" && options.GetNamedString(L"rpId") == rpId);
        require(!options.HasKey(L"allowCredentials") || !options.GetNamedArray(L"allowCredentials").Size());
    }
    // Neither origin nor ceremony type comes from the node. Only the canonical
    // base64url challenge is interpolated. Return these exact signed bytes.
    request.clientJSON = R"({"type":"webauthn.)" + winrt::to_string(action)
        + R"(","challenge":")" + challenge + R"(","origin":"https://)" + winrt::to_string(rpId)
        + R"(","crossOrigin":false})";
    return request;
}

void checkResult(HRESULT status) {
    if (SUCCEEDED(status)) return;
    if (status == NTE_USER_CANCELLED || status == HRESULT_FROM_WIN32(ERROR_CANCELLED)) throw cancelled;
    if (status == HRESULT_FROM_WIN32(ERROR_TIMEOUT) || status == HRESULT_FROM_WIN32(WAIT_TIMEOUT)) throw timedOut;
    if (status == HRESULT_FROM_WIN32(ERROR_BUSY)) throw "ERR_PASSKEY_BUSY";
    throw unavailable;
}

void put(const JsonObject& obj, const wchar_t* key, const std::string& value) {
    obj.Insert(key, JsonValue::CreateStringValue(winrt::to_hstring(value)));
}

struct Provider {
    std::string key;
    Bytes id;
    std::string name;
    bool locked;
};

struct Discovery {
    DWORD reported = 0;
    std::vector<Provider> providers;
};

// Windows supplies an opaque, variable-length identifier. Only a fixed-size
// lookup key crosses IPC. Resolve it against a fresh list for each ceremony.
Discovery availableProviders(const auto& api) {
    if (api.api < WEBAUTHN_API_VERSION_9 || !api.list || !api.freeList) return {};
    // Windows 11 26H2 can reject a null options pointer with NTE_INVALID_PARAMETER.
    WEBAUTHN_AUTHENTICATOR_DETAILS_OPTIONS options{};
    options.dwVersion = WEBAUTHN_AUTHENTICATOR_DETAILS_OPTIONS_CURRENT_VERSION;
    PWEBAUTHN_AUTHENTICATOR_DETAILS_LIST raw = nullptr;
    const auto status = api.list(&options, &raw);
    std::unique_ptr<WEBAUTHN_AUTHENTICATOR_DETAILS_LIST, decltype(&WebAuthNFreeAuthenticatorList)>
        list(raw, api.freeList);
    if (status == NTE_NOT_FOUND || status == NTE_NOT_SUPPORTED || status == E_NOTIMPL ||
        status == HRESULT_FROM_WIN32(ERROR_NOT_SUPPORTED)) return {};
    checkResult(status);
    if (!list) return {};
    Discovery result{list->cAuthenticatorDetails, {}};
    if (!list->ppAuthenticatorDetails) return result;
    for (DWORD i = 0; i < list->cAuthenticatorDetails; ++i) {
        auto item = list->ppAuthenticatorDetails[i];
        // The returned version and vault lock state aren't enablement flags.
        // Use the v9 base fields and require an ID for explicit targeting.
        if (!item || !item->pbAuthenticatorId || !item->cbAuthenticatorId) continue;
        BYTE digest[32];
        require(BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0, item->pbAuthenticatorId,
            item->cbAuthenticatorId, digest, sizeof(digest)) == 0, unavailable);
        auto key = encode(digest, sizeof(digest));
        std::string name;
        if (item->pwszAuthenticatorName) name = winrt::to_string(item->pwszAuthenticatorName);
        if (name.size() > 512 || name.find_first_not_of(" \t\r\n") == std::string::npos)
            name = "Passkey provider " + std::to_string(i + 1);
        result.providers.push_back({std::move(key),
            Bytes(item->pbAuthenticatorId, item->pbAuthenticatorId + item->cbAuthenticatorId),
            std::move(name), item->bLocked != FALSE});
    }
    return result;
}

JsonObject providerList(const Discovery& discovery) {
    JsonObject response;
    response.Insert(L"reported", JsonValue::CreateNumberValue(discovery.reported));
    JsonArray result;
    for (const auto& provider : discovery.providers) {
        JsonObject item;
        put(item, L"id", provider.key);
        put(item, L"name", provider.name);
        item.Insert(L"locked", JsonValue::CreateBooleanValue(provider.locked));
        result.Append(item);
    }
    response.Insert(L"providers", result);
    return response;
}

void resolveProvider(const auto& api, Request& request) {
    request.providerId.clear();
    if (request.providerKey.empty()) return;
    auto discovery = availableProviders(api);
    for (auto& provider : discovery.providers) {
        if (provider.key == request.providerKey) {
            request.providerId = std::move(provider.id);
            return;
        }
    }
    throw unavailable;
}

// Plugins can read the original WebAuthn options as JSON. Reconstruct only
// the fields we actually pass to Windows, never arbitrary node extensions.
std::string pluginJSON(const Request& request) {
    JsonObject options;
    put(options, L"challenge", request.challenge);
    options.Insert(L"timeout", JsonValue::CreateNumberValue(timeoutMs));
    if (request.creating()) {
        JsonObject rp;
        put(rp, L"id", winrt::to_string(rpId));
        put(rp, L"name", "Pepper");
        options.Insert(L"rp", rp);
        JsonObject user;
        put(user, L"id", encode(request.userId.data(), static_cast<DWORD>(request.userId.size())));
        user.Insert(L"name", JsonValue::CreateStringValue(request.name));
        user.Insert(L"displayName", JsonValue::CreateStringValue(request.displayName));
        options.Insert(L"user", user);
        options.Insert(L"pubKeyCredParams", JsonArray::Parse(LR"([{"type":"public-key","alg":-7}])"));
        options.Insert(L"authenticatorSelection", JsonObject::Parse(
            LR"({"residentKey":"required","requireResidentKey":true,"userVerification":"required"})"));
        put(options, L"attestation", "none");
        options.Insert(L"excludeCredentials", JsonArray{});
    } else {
        put(options, L"rpId", winrt::to_string(rpId));
        put(options, L"userVerification", "required");
        options.Insert(L"allowCredentials", JsonArray{});
    }
    return winrt::to_string(options.Stringify());
}

JsonObject credential(const WEBAUTHN_CLIENT_DATA& client, const BYTE* id, DWORD size, const JsonObject& response) {
    put(response, L"clientDataJSON", encode(client.pbClientDataJSON, client.cbClientDataJSON));
    JsonObject result;
    const auto identifier = encode(id, size);
    put(result, L"id", identifier);
    put(result, L"rawId", identifier);
    put(result, L"type", "public-key");
    result.Insert(L"response", response);
    result.Insert(L"clientExtensionResults", JsonObject{});
    return result;
}

JsonObject assertion(const std::string& node, const WEBAUTHN_CLIENT_DATA& client, const WEBAUTHN_ASSERTION& auth) {
    require(belongsTo(node, auth.pbUserId, auth.cbUserId), wrongNode);
    JsonObject response;
    put(response, L"authenticatorData", encode(auth.pbAuthenticatorData, auth.cbAuthenticatorData));
    put(response, L"signature", encode(auth.pbSignature, auth.cbSignature));
    put(response, L"userHandle", encode(auth.pbUserId, auth.cbUserId));
    return credential(client, auth.Credential.pbId, auth.Credential.cbId, response);
}

// The request and UTF-8 buffer outlive the synchronous call. Leaving the ID
// empty preserves the system picker, even when plugin providers are available.
template<class Options>
Options ceremonyOptions(DWORD api, Request& request, std::string& json) {
    constexpr bool creating = std::is_same_v<Options, WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS>;
    Options options{};
    options.dwVersion = creating ? versions(api).make : versions(api).get;
    options.dwTimeoutMilliseconds = timeoutMs;
    options.dwUserVerificationRequirement = WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED;
    if constexpr (creating) {
        options.bRequireResidentKey = TRUE;
        options.dwAttestationConveyancePreference = WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_NONE;
    }
    if (api >= WEBAUTHN_API_VERSION_9) {
        json = pluginJSON(request);
        if constexpr (creating) {
            options.cbPublicKeyCredentialCreationOptionsJSON = static_cast<DWORD>(json.size());
            options.pbPublicKeyCredentialCreationOptionsJSON = reinterpret_cast<PBYTE>(json.data());
        } else {
            options.cbPublicKeyCredentialRequestOptionsJSON = static_cast<DWORD>(json.size());
            options.pbPublicKeyCredentialRequestOptionsJSON = reinterpret_cast<PBYTE>(json.data());
        }
        if (!request.providerId.empty()) {
            options.cbAuthenticatorId = static_cast<DWORD>(request.providerId.size());
            options.pbAuthenticatorId = request.providerId.data();
        }
    } else {
        require(request.providerId.empty(), unavailable);
    }
    return options;
}

JsonObject perform(const WebAuthn& api, HWND window, Request& request) {
    require(api.api >= WEBAUTHN_API_VERSION_1, unavailable);
    resolveProvider(api, request);
    require(IsWindow(window) && GetForegroundWindow() == window, unavailable);
    WEBAUTHN_CLIENT_DATA client{WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
        static_cast<DWORD>(request.clientJSON.size()), reinterpret_cast<PBYTE>(request.clientJSON.data()),
        WEBAUTHN_HASH_ALGORITHM_SHA_256};

    std::string json;
    if (request.creating()) {
        require(api.make && api.freeAttestation, unavailable);
        WEBAUTHN_RP_ENTITY_INFORMATION rp{WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION,
            rpId, L"Pepper", nullptr};
        WEBAUTHN_USER_ENTITY_INFORMATION user{WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
            static_cast<DWORD>(request.userId.size()), request.userId.data(), request.name.c_str(),
            nullptr, request.displayName.c_str()};
        WEBAUTHN_COSE_CREDENTIAL_PARAMETER es256{WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
            WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY, WEBAUTHN_COSE_ALGORITHM_ECDSA_P256_WITH_SHA256};
        WEBAUTHN_COSE_CREDENTIAL_PARAMETERS algorithms{1, &es256};
        auto options = ceremonyOptions<WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS>(api.api, request, json);
        PWEBAUTHN_CREDENTIAL_ATTESTATION raw = nullptr;
        checkResult(api.make(window, &rp, &user, &algorithms, &client, &options, &raw));
        std::unique_ptr<WEBAUTHN_CREDENTIAL_ATTESTATION, decltype(&WebAuthNFreeCredentialAttestation)>
            attestation(raw, api.freeAttestation);
        require(raw != nullptr, unavailable);
        JsonObject response;
        put(response, L"attestationObject", encode(raw->pbAttestationObject, raw->cbAttestationObject));
        return credential(client, raw->pbCredentialId, raw->cbCredentialId, response);
    }

    require(api.get && api.freeAssertion, unavailable);
    auto options = ceremonyOptions<WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS>(api.api, request, json);
    PWEBAUTHN_ASSERTION raw = nullptr;
    checkResult(api.get(window, rpId, &client, &options, &raw));
    std::unique_ptr<WEBAUTHN_ASSERTION, decltype(&WebAuthNFreeAssertion)> auth(raw, api.freeAssertion);
    require(raw != nullptr, unavailable);
    return assertion(request.node, client, *auth);
}

JsonObject readRequest() {
    std::string line;
    for (char c; std::cin.get(c) && c != '\n';) {
        require(line.size() < 131072);
        line += c;
    }
    return JsonObject::Parse(winrt::to_hstring(line));
}

HWND parseWindow(const JsonObject& input) {
    auto text = winrt::to_string(input.GetNamedString(L"hwnd"));
    uintptr_t handle = 0;
    const char* end = text.data() + text.size();
    auto parsed = std::from_chars(text.data(), end, handle);
    require(parsed.ec == std::errc{} && parsed.ptr == end && handle);
    return reinterpret_cast<HWND>(handle);
}

template<class F>
void expectError(const char* expected, F run) {
    try { run(); }
    catch (const char* actual) { require(expected == actual); return; }
    throw invalid;
}

// Reproduce the stricter Windows implementation without querying real vaults.
HRESULT WINAPI testAuthenticatorList(PCWEBAUTHN_AUTHENTICATOR_DETAILS_OPTIONS options,
                                     PWEBAUTHN_AUTHENTICATOR_DETAILS_LIST* result) {
    if (!options || options->dwVersion != WEBAUTHN_AUTHENTICATOR_DETAILS_OPTIONS_VERSION_1)
        return NTE_INVALID_PARAMETER;
    static BYTE local[] = {0xff, 0xfb};
    static BYTE plugin[1536] = {0xff, 0xfb, 0, 42};
    static BYTE locked[] = {7};
    static WEBAUTHN_AUTHENTICATOR_DETAILS hello{
        WEBAUTHN_AUTHENTICATOR_DETAILS_VERSION_1, sizeof(local), local, L"Windows Hello", 0, nullptr, FALSE};
    static WEBAUTHN_AUTHENTICATOR_DETAILS manager{
        WEBAUTHN_AUTHENTICATOR_DETAILS_VERSION_1, sizeof(plugin), plugin, L"Test Manager", 0, nullptr, FALSE};
    static WEBAUTHN_AUTHENTICATOR_DETAILS vault{0, sizeof(locked), locked, L"Test Vault", 0, nullptr, TRUE};
    static PWEBAUTHN_AUTHENTICATOR_DETAILS entries[]{&hello, &manager, &vault, nullptr};
    static WEBAUTHN_AUTHENTICATOR_DETAILS_LIST list{4, entries};
    *result = &list;
    return S_OK;
}

struct TestApi {
    DWORD api = WEBAUTHN_API_VERSION_9;
    decltype(&WebAuthNGetAuthenticatorList) list = testAuthenticatorList;
    decltype(&WebAuthNFreeAuthenticatorList) freeList = [](PWEBAUTHN_AUTHENTICATOR_DETAILS_LIST) {};
};

void testProviders(Request registration, const JsonObject& input) {
    using Make = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS;
    using Get = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS;
    const auto discovery = providerList(availableProviders(TestApi{}));
    const auto providers = discovery.GetNamedArray(L"providers");
    require(discovery.GetNamedNumber(L"reported") == 4 && providers.Size() == 3);
    auto item = providers.GetObjectAt(1);
    require(item.GetNamedString(L"name") == L"Test Manager" && providers.GetObjectAt(2).GetNamedBoolean(L"locked"));
    auto selected = JsonObject::Parse(input.Stringify());
    selected.Insert(L"providerId", item.GetNamedValue(L"id"));
    auto recovery = parse(selected);
    resolveProvider(TestApi{}, recovery);
    auto stale = recovery;
    expectError(unavailable, [&] { resolveProvider(TestApi{8}, stale); });
    put(selected, L"providerId", "__s=");
    expectError(invalid, [&] { parse(selected); });

    std::string json;
    auto get = ceremonyOptions<Get>(9, recovery, json);
    require(get.dwVersion == 9 && get.cbAuthenticatorId == 1536 && get.pbAuthenticatorId[3] == 42);
    require(get.cbPublicKeyCredentialRequestOptionsJSON == json.size());
    auto request = JsonObject::Parse(winrt::to_hstring(json));
    require(request.GetNamedString(L"rpId") == rpId && request.GetNamedString(L"userVerification") == L"required");
    require(!request.HasKey(L"extensions") && !request.GetNamedArray(L"allowCredentials").Size());
    expectError(unavailable, [&] { ceremonyOptions<Get>(8, recovery, json); });
    recovery.providerKey.clear();
    resolveProvider(TestApi{}, recovery);
    auto picker = ceremonyOptions<Get>(10, recovery, json);
    require(picker.dwVersion == 9 && !picker.cbAuthenticatorId && !picker.pbAuthenticatorId);
    auto legacy = ceremonyOptions<Get>(1, recovery, json);
    require(legacy.dwVersion == 4 && !legacy.cbPublicKeyCredentialRequestOptionsJSON);
    require(ceremonyOptions<Make>(1, registration, json).dwVersion == 3);

    registration.providerKey = winrt::to_string(providers.GetObjectAt(2).GetNamedString(L"id"));
    resolveProvider(TestApi{}, registration);
    auto make = ceremonyOptions<Make>(9, registration, json);
    require(make.dwVersion == 9 && make.bRequireResidentKey && make.cbAuthenticatorId == 1 && make.pbAuthenticatorId[0] == 7);
    require(make.cbPublicKeyCredentialCreationOptionsJSON == json.size());
    auto creation = JsonObject::Parse(winrt::to_hstring(json));
    require(creation.GetNamedObject(L"rp").GetNamedString(L"id") == rpId);
    require(creation.GetNamedObject(L"authenticatorSelection").GetNamedString(L"userVerification") == L"required");
    require(winrt::to_string(creation.GetNamedString(L"challenge")) == registration.challenge);
    expectError(cancelled, [] { checkResult(NTE_USER_CANCELLED); });
    expectError(timedOut, [] { checkResult(HRESULT_FROM_WIN32(ERROR_TIMEOUT)); });
}

// Exercise both sides of the node boundary without prompting a CI user.
void selfTest() {
    constexpr auto node = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
    constexpr auto other = "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f";
    constexpr auto handle = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-Pw";
    JsonObject input;
    put(input, L"nodeId", node);
    put(input, L"action", "create");
    put(input, L"options", std::string(R"({"rp":{"id":"peppermessenger.com"},)")
        + R"("challenge":"AAECAwQFBgcICQoLDA0ODw","pubKeyCredParams":[{"type":"public-key","alg":-7}],)"
        + R"("user":{"id":")" + handle + R"(","name":"Test","displayName":"Test"}})");
    auto registration = parse(input);
    require(registration.creating() && registration.userId.size() == 64);
    put(input, L"nodeId", other);
    try { parse(input); throw unavailable; }
    catch (const char* error) { require(error == invalid); }

    put(input, L"action", "get");
    put(input, L"options", R"({"rpId":"example.net","challenge":"AAECAwQFBgcICQoLDA0ODw"})");
    try { parse(input); throw unavailable; }
    catch (const char* error) { require(error == invalid); }

    put(input, L"nodeId", node);
    put(input, L"options", R"({"rpId":"peppermessenger.com","challenge":"AAECAwQFBgcICQoLDA0ODw","allowCredentials":[],"extensions":{"ignored":true}})");
    testProviders(registration, input);
    auto recovery = parse(input);
    require(!recovery.creating());
    require(recovery.clientJSON == R"({"type":"webauthn.get","challenge":"AAECAwQFBgcICQoLDA0ODw","origin":"https://peppermessenger.com","crossOrigin":false})");
    WEBAUTHN_CLIENT_DATA client{1, static_cast<DWORD>(recovery.clientJSON.size()),
        reinterpret_cast<PBYTE>(recovery.clientJSON.data()), WEBAUTHN_HASH_ALGORITHM_SHA_256};
    WEBAUTHN_ASSERTION auth{};
    auth.cbUserId = 64;
    auth.pbUserId = registration.userId.data();
    auth.Credential.pbId = auth.pbSignature = auth.pbAuthenticatorData = auth.pbUserId;
    auth.Credential.cbId = auth.cbSignature = auth.cbAuthenticatorData = 3;
    try { assertion(other, client, auth); throw unavailable; }
    catch (const char* error) { require(error == wrongNode); }
    auto result = assertion(node, client, auth);
    require(result.GetNamedString(L"id") == L"AAEC" && result.GetNamedString(L"rawId") == L"AAEC");
    auto response = result.GetNamedObject(L"response");
    require(winrt::to_string(response.GetNamedString(L"userHandle")) == handle);
    auto signedBytes = decode(winrt::to_string(response.GetNamedString(L"clientDataJSON")));
    require(std::string(signedBytes.begin(), signedBytes.end()) == recovery.clientJSON);
}
} // namespace

int main(int argc, char** argv) {
    const bool test = argc == 2 && std::string_view(argv[1]) == "--self-test";
    const char* error = unavailable;
    try {
        winrt::init_apartment();
        if (test) {
            selfTest();
            std::cout << "Passkey self-test passed\n";
            return 0;
        }
        if (argc == 2 && std::string_view(argv[1]) == "--test-providers") {
            JsonObject result;
            result.Insert(L"value", providerList(availableProviders(TestApi{})));
            std::cout << winrt::to_string(result.Stringify()) << '\n';
            return 0;
        }
        require(argc == 1);
        error = invalid;
        const auto input = readRequest();
        auto window = parseWindow(input);
        WebAuthn api;
        JsonObject result;
        if (input.GetNamedString(L"action") == L"providers") {
            error = unavailable;
            require(IsWindow(window) != FALSE, unavailable);
            result.Insert(L"value", providerList(availableProviders(api)));
        } else {
            auto request = parse(input);
            error = unavailable;
            result.Insert(L"value", perform(api, window, request));
        }
        std::cout << winrt::to_string(result.Stringify()) << '\n';
        return 0;
    } catch (const char* code) {
        error = code;
    } catch (...) {
        // Do not include parser diagnostics, WebAuthn details or any input data.
    }
    std::cout << "{\"error\":\"" << error << "\"}\n";
    return test ? 1 : 0;
}
