#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include "../ios/PepperIroh.h"

// JNI's modified UTF-8 cannot represent emoji as standard UTF-8. Marshal bytes
// across the boundary so JSON strings arrive unmodified on both sides.
static char *copy_bytes(JNIEnv *env, jbyteArray bytes) {
    jsize size = (*env)->GetArrayLength(env, bytes);
    char *copy = malloc((size_t)size + 1);
    if (!copy) return NULL;
    (*env)->GetByteArrayRegion(env, bytes, 0, size, (jbyte *)copy);
    if ((*env)->ExceptionCheck(env) || memchr(copy, 0, size)) {
        free(copy);
        return NULL;
    }
    copy[size] = 0;
    return copy;
}

static jbyteArray take_json(JNIEnv *env, char *json) {
    if (!json) return NULL;
    jsize count = (jsize)strlen(json);
    jbyteArray result = (*env)->NewByteArray(env, count);
    if (result) (*env)->SetByteArrayRegion(env, result, 0, count, (jbyte *)json);
    pepper_iroh_free(json);
    return result;
}

JNIEXPORT jboolean JNICALL
Java_com_friendlyventures_pepper_iroh_PepperIrohModule_linkEligible(
    JNIEnv *env, jobject instance, jbyteArray href) {
    char *url = copy_bytes(env, href);
    if (!url) return JNI_FALSE;
    bool eligible = pepper_link_eligible(url);
    free(url);
    return eligible ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL
Java_com_friendlyventures_pepper_iroh_PepperIrohModule_linkPreview(
    JNIEnv *env, jobject instance, jbyteArray href) {
    char *url = copy_bytes(env, href);
    if (!url) return NULL;
    char *json = pepper_link_preview(url);
    free(url);
    return take_json(env, json);
}

JNIEXPORT jbyteArray JNICALL
Java_com_friendlyventures_pepper_iroh_PepperIrohModule_exchange(
    JNIEnv *env, jobject instance, jbyteArray endpoint, jbyteArray json, jlong transfer_id) {
    char *id = copy_bytes(env, endpoint);
    if (!id) return NULL;
    char *payload = copy_bytes(env, json);
    PepperIrohReply reply = {0};
    if (payload) {
        reply = transfer_id ? pepper_iroh_transfer(id, payload, (uint64_t)transfer_id)
                          : pepper_iroh_request(id, payload);
    }
    free(id);
    free(payload);
    return take_json(env, reply.json);
}

JNIEXPORT void JNICALL
Java_com_friendlyventures_pepper_iroh_PepperIrohModule_networkChange(
    JNIEnv *env, jobject instance) {
    pepper_iroh_network_change();
}

JNIEXPORT jdouble JNICALL
Java_com_friendlyventures_pepper_iroh_PepperIrohModule_progress(
    JNIEnv *env, jobject instance, jlong transfer_id) {
    return pepper_iroh_transfer_progress((uint64_t)transfer_id);
}

JNIEXPORT jdouble JNICALL
Java_com_friendlyventures_pepper_iroh_PepperIrohModule_route(
    JNIEnv *env, jobject instance, jlong transfer_id) {
    return pepper_iroh_transfer_route((uint64_t)transfer_id);
}

JNIEXPORT jboolean JNICALL
Java_com_friendlyventures_pepper_iroh_PepperIrohModule_cancel(
    JNIEnv *env, jobject instance, jlong transfer_id) {
    return pepper_iroh_cancel_transfer((uint64_t)transfer_id) ? JNI_TRUE : JNI_FALSE;
}

// Private call handles cross JNI. Audio never crosses the JS bridge.
uint64_t pepper_voice_create(const char *call_id, bool caller);
char *pepper_voice_offer(uint64_t handle);
char *pepper_voice_home(uint64_t handle, const char *json);
bool pepper_voice_probe(uint64_t handle, const char *paired, const char *home);
char *pepper_voice_confirm(uint64_t handle, const char *paired, const char *report);
bool pepper_voice_connect_observed(uint64_t handle, const char *offer);
bool pepper_voice_connect(uint64_t handle, const char *offer);
bool pepper_voice_capture(uint64_t handle, const int16_t *pcm, size_t count);
bool pepper_voice_playout(uint64_t handle, int16_t *pcm, size_t count);
bool pepper_voice_alive(uint64_t handle);
bool pepper_voice_mute(uint64_t handle, bool muted);
void pepper_voice_close(uint64_t handle);

#define VOICE(method) Java_com_friendlyventures_pepper_iroh_VoiceNative_##method
enum { FRAME_SAMPLES = 960 };

JNIEXPORT jlong JNICALL VOICE(create)(JNIEnv *env, jobject obj, jbyteArray id, jboolean caller) {
    char *value = copy_bytes(env, id);
    if (!value) return 0;
    uint64_t handle = pepper_voice_create(value, caller);
    free(value);
    return (jlong)handle;
}

JNIEXPORT jbyteArray JNICALL VOICE(offer)(JNIEnv *env, jobject obj, jlong handle) {
    return take_json(env, pepper_voice_offer(handle));
}

JNIEXPORT jbyteArray JNICALL VOICE(home)(JNIEnv *env, jobject obj, jlong handle, jbyteArray json) {
    if ((*env)->GetArrayLength(env, json) > 4096) return NULL;
    char *value = copy_bytes(env, json);
    if (!value) return NULL;
    char *reply = pepper_voice_home(handle, value);
    free(value);
    return take_json(env, reply);
}

JNIEXPORT jboolean JNICALL VOICE(probe)(
    JNIEnv *env, jobject obj, jlong handle, jbyteArray paired, jbyteArray home) {
    char *id = copy_bytes(env, paired);
    if (!id) return JNI_FALSE;
    char *value = copy_bytes(env, home);
    bool ok = value && pepper_voice_probe(handle, id, value);
    free(value);
    free(id);
    return ok;
}

JNIEXPORT jbyteArray JNICALL VOICE(confirm)(
    JNIEnv *env, jobject obj, jlong handle, jbyteArray paired, jbyteArray report) {
    char *id = copy_bytes(env, paired);
    if (!id) return NULL;
    char *value = copy_bytes(env, report);
    char *offer = value ? pepper_voice_confirm(handle, id, value) : NULL;
    free(value);
    free(id);
    return take_json(env, offer);
}

JNIEXPORT jboolean JNICALL VOICE(connect)(
    JNIEnv *env, jobject obj, jlong handle, jbyteArray remote, jboolean observed) {
    char *value = copy_bytes(env, remote);
    if (!value) return JNI_FALSE;
    bool ok = observed ? pepper_voice_connect_observed(handle, value)
                       : pepper_voice_connect(handle, value);
    free(value);
    return ok;
}

JNIEXPORT void JNICALL VOICE(capture)(JNIEnv *env, jobject obj, jlong handle, jshortArray input) {
    if ((*env)->GetArrayLength(env, input) != FRAME_SAMPLES) return;
    jshort frame[FRAME_SAMPLES];
    (*env)->GetShortArrayRegion(env, input, 0, FRAME_SAMPLES, frame);
    if (!(*env)->ExceptionCheck(env)) pepper_voice_capture(handle, frame, FRAME_SAMPLES);
}

JNIEXPORT void JNICALL VOICE(playout)(JNIEnv *env, jobject obj, jlong handle, jshortArray output) {
    if ((*env)->GetArrayLength(env, output) != FRAME_SAMPLES) return;
    jshort frame[FRAME_SAMPLES];
    if (!pepper_voice_playout(handle, frame, FRAME_SAMPLES)) memset(frame, 0, sizeof(frame));
    (*env)->SetShortArrayRegion(env, output, 0, FRAME_SAMPLES, frame);
}

JNIEXPORT jboolean JNICALL VOICE(alive)(JNIEnv *env, jobject obj, jlong handle) {
    return pepper_voice_alive(handle);
}

JNIEXPORT jboolean JNICALL VOICE(mute)(JNIEnv *env, jobject obj, jlong handle, jboolean muted) {
    return pepper_voice_mute(handle, muted);
}

JNIEXPORT void JNICALL VOICE(close)(JNIEnv *env, jobject obj, jlong handle) {
    pepper_voice_close(handle);
}
