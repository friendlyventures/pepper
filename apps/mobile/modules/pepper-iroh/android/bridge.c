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
