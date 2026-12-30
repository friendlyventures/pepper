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
typedef struct {
    uint64_t generation, epoch, timestamp_us;
    uint16_t width, height;
    uint8_t kind, keyframe;
} VideoMetadata;
_Static_assert(sizeof(VideoMetadata) == 32, "video ABI");
char *pepper_voice_video(uint64_t handle, const char *json);
bool pepper_voice_video_send(uint64_t handle, const VideoMetadata *meta, const uint8_t *data, size_t len);
size_t pepper_voice_video_read(uint64_t handle, VideoMetadata *meta, uint8_t *data, size_t capacity);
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

JNIEXPORT jbyteArray JNICALL VOICE(video)(JNIEnv *env, jobject obj, jlong handle, jbyteArray json) {
    if ((*env)->GetArrayLength(env, json) > 256) return NULL;
    char *value = copy_bytes(env, json);
    if (!value) return NULL;
    char *reply = pepper_voice_video(handle, value);
    free(value);
    return take_json(env, reply);
}

enum { VIDEO_LIMIT = 512 * 1024 };

JNIEXPORT jboolean JNICALL VOICE(videoSend)(JNIEnv *env, jobject obj, jlong handle,
    jlong generation, jlong epoch, jlong pts, jint width, jint height, jint kind, jboolean idr, jbyteArray data) {
    jsize len = (*env)->GetArrayLength(env, data);
    if (len <= 0 || len > VIDEO_LIMIT || generation < 1 || epoch < 1 || pts < 0 ||
        width < 16 || height < 16 || width > 1920 || height > 1920 ||
        (width > 1080 && height > 1080) || (width & 1) || (height & 1) ||
        (kind != 1 && kind != 2)) return JNI_FALSE;
    VideoMetadata meta = { generation, epoch, pts, width, height, kind, idr };
    jbyte *bytes = (*env)->GetByteArrayElements(env, data, NULL);
    if (!bytes) return JNI_FALSE;
    bool ok = pepper_voice_video_send(handle, &meta, (const uint8_t *)bytes, len);
    (*env)->ReleaseByteArrayElements(env, data, bytes, JNI_ABORT);
    return ok;
}

JNIEXPORT jint JNICALL VOICE(videoRead)(JNIEnv *env, jobject obj, jlong handle,
    jlongArray fields, jobject buffer) {
    if ((*env)->GetArrayLength(env, fields) != 7 ||
        (*env)->GetDirectBufferCapacity(env, buffer) < VIDEO_LIMIT) return 0;
    uint8_t *data = (*env)->GetDirectBufferAddress(env, buffer);
    if (!data) return 0;
    VideoMetadata meta = {0};
    size_t n = pepper_voice_video_read(handle, &meta, data, VIDEO_LIMIT);
    if (!n || n > VIDEO_LIMIT) return 0;
    jlong values[] = { meta.generation, meta.epoch, meta.timestamp_us, meta.width, meta.height,
                       meta.kind, meta.keyframe };
    (*env)->SetLongArrayRegion(env, fields, 0, 7, values);
    return (jint)n;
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

JNIEXPORT jboolean JNICALL VOICE(playout)(JNIEnv *env, jobject obj, jlong handle, jshortArray output) {
    if ((*env)->GetArrayLength(env, output) != FRAME_SAMPLES) return JNI_FALSE;
    jshort frame[FRAME_SAMPLES];
    if (!pepper_voice_playout(handle, frame, FRAME_SAMPLES)) return JNI_FALSE;
    (*env)->SetShortArrayRegion(env, output, 0, FRAME_SAMPLES, frame);
    return JNI_TRUE;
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

// Group handles live in a separate Rust registry. No individual media or
// home routing operation can target them. Only the mixer touches PCM.
uint64_t pepper_group_create(void);
char *pepper_group_offer(uint64_t, uint8_t, const char *, bool);
bool pepper_group_connect(uint64_t, uint8_t, const char *, const char *);
bool pepper_group_admit(uint64_t, const char *, const char *);
bool pepper_group_alive(uint64_t, uint8_t, const char *);
bool pepper_group_revoke(uint64_t, uint8_t, const char *);
bool pepper_group_mute(uint64_t, bool);
bool pepper_group_capture(uint64_t, const int16_t *, size_t);
bool pepper_group_playout(uint64_t, int16_t *, size_t);
void pepper_group_close(uint64_t);

#define GROUP(method) Java_com_friendlyventures_pepper_iroh_GroupNative_##method

static char *group_edge(JNIEnv *env, jint slot, jbyteArray id) {
    if (slot < 1 || slot > 2 || !id || (*env)->GetArrayLength(env, id) != 36) return NULL;
    return copy_bytes(env, id);
}

JNIEXPORT jlong JNICALL GROUP(create)(JNIEnv *env, jobject obj) {
    return (jlong)pepper_group_create();
}

JNIEXPORT jbyteArray JNICALL GROUP(offer)(
    JNIEnv *env, jobject obj, jlong handle, jint slot, jbyteArray edge, jboolean caller) {
    char *id = group_edge(env, slot, edge);
    if (!id) return NULL;
    char *json = pepper_group_offer(handle, slot, id, caller);
    free(id);
    return take_json(env, json);
}

JNIEXPORT jboolean JNICALL GROUP(connect)(
    JNIEnv *env, jobject obj, jlong handle, jint slot, jbyteArray edge, jbyteArray remote) {
    if ((*env)->GetArrayLength(env, remote) > 1024) return JNI_FALSE;
    char *id = group_edge(env, slot, edge);
    if (!id) return JNI_FALSE;
    char *offer = copy_bytes(env, remote);
    bool ok = offer && pepper_group_connect(handle, slot, id, offer);
    free(offer);
    free(id);
    return ok;
}

JNIEXPORT jboolean JNICALL GROUP(admit)(
    JNIEnv *env, jobject obj, jlong handle, jbyteArray first, jbyteArray second) {
    char *a = group_edge(env, 1, first);
    if (first && !a) return JNI_FALSE;
    char *b = group_edge(env, 2, second);
    bool ok = (!second || b) && (a || b) && pepper_group_admit(handle, a, b);
    free(b);
    free(a);
    return ok;
}

JNIEXPORT jboolean JNICALL GROUP(alive)(
    JNIEnv *env, jobject obj, jlong handle, jint slot, jbyteArray edge) {
    char *id = group_edge(env, slot, edge);
    bool ok = id && pepper_group_alive(handle, slot, id);
    free(id);
    return ok;
}

JNIEXPORT jboolean JNICALL GROUP(revoke)(
    JNIEnv *env, jobject obj, jlong handle, jint slot, jbyteArray edge) {
    char *id = group_edge(env, slot, edge);
    bool ok = id && pepper_group_revoke(handle, slot, id);
    free(id);
    return ok;
}

JNIEXPORT jboolean JNICALL GROUP(mute)(JNIEnv *env, jobject obj, jlong handle, jboolean muted) {
    return pepper_group_mute(handle, muted);
}

JNIEXPORT void JNICALL GROUP(capture)(JNIEnv *env, jobject obj, jlong handle, jshortArray input) {
    if ((*env)->GetArrayLength(env, input) != FRAME_SAMPLES) return;
    jshort frame[FRAME_SAMPLES];
    (*env)->GetShortArrayRegion(env, input, 0, FRAME_SAMPLES, frame);
    if (!(*env)->ExceptionCheck(env)) pepper_group_capture(handle, frame, FRAME_SAMPLES);
}

JNIEXPORT jboolean JNICALL GROUP(playout)(JNIEnv *env, jobject obj, jlong handle, jshortArray output) {
    if ((*env)->GetArrayLength(env, output) != FRAME_SAMPLES) return JNI_FALSE;
    jshort frame[FRAME_SAMPLES];
    if (!pepper_group_playout(handle, frame, FRAME_SAMPLES)) return JNI_FALSE;
    (*env)->SetShortArrayRegion(env, output, 0, FRAME_SAMPLES, frame);
    return JNI_TRUE;
}

JNIEXPORT void JNICALL GROUP(close)(JNIEnv *env, jobject obj, jlong handle) {
    pepper_group_close(handle);
}

uint64_t pepper_ring_open(const char *, const char *, const char *, uint64_t);
char *pepper_ring_status(uint64_t);
bool pepper_ring_presented(uint64_t);
bool pepper_ring_answer(uint64_t);
bool pepper_ring_decline(uint64_t);
uint64_t pepper_ring_audio(uint64_t, bool, bool);
void pepper_ring_close(uint64_t);

#define RING(method) Java_com_friendlyventures_pepper_iroh_RingNative_##method

JNIEXPORT jlong JNICALL RING(open)(JNIEnv *env, jobject obj, jbyteArray home,
                                  jbyteArray credential, jbyteArray event, jlong expires) {
    char *peer = copy_bytes(env, home);
    if (!peer) return 0;
    char *token = copy_bytes(env, credential);
    char *id = token ? copy_bytes(env, event) : NULL;
    uint64_t h = id ? pepper_ring_open(peer, token, id, expires) : 0;
    free(id);
    free(token);
    free(peer);
    return (jlong)h;
}

JNIEXPORT jbyteArray JNICALL RING(status)(JNIEnv *env, jobject obj, jlong h) {
    return take_json(env, pepper_ring_status(h));
}

JNIEXPORT jboolean JNICALL RING(presented)(JNIEnv *env, jobject obj, jlong h) {
    return pepper_ring_presented(h);
}

JNIEXPORT jboolean JNICALL RING(answer)(JNIEnv *env, jobject obj, jlong h) {
    return pepper_ring_answer(h);
}

JNIEXPORT jboolean JNICALL RING(decline)(JNIEnv *env, jobject obj, jlong h) {
    return pepper_ring_decline(h);
}

JNIEXPORT jlong JNICALL RING(audio)(JNIEnv *env, jobject obj, jlong h, jboolean active, jboolean muted) {
    return (jlong)pepper_ring_audio(h, active, muted);
}

JNIEXPORT void JNICALL RING(close)(JNIEnv *env, jobject obj, jlong h) {
    pepper_ring_close(h);
}
