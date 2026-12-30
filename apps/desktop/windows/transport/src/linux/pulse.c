// Single-threaded PulseAudio client, also supported by PipeWire's pulse server.
// No callback crosses the Rust ABI. The helper owns this loop for one call.
#include <pulse/pulseaudio.h>
#include <stdlib.h>
#include <stdio.h>
#include <stddef.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/un.h>

// Electron's extra stdio channels on Linux are anonymous socket pairs.
// Only duplicate them when a mutually authorized media call opts in.
int pepper_media_socket(int fd) {
    int type = 0;
    struct sockaddr_un peer = {0};
    socklen_t len = sizeof type, size = sizeof peer;
    if ((fd != 3 && fd != 4) ||
        getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &len) || type != SOCK_STREAM ||
        getpeername(fd, (struct sockaddr *)&peer, &size) ||
        peer.sun_family != AF_UNIX || size > offsetof(struct sockaddr_un, sun_path))
        return -1;
    return fcntl(fd, F_DUPFD_CLOEXEC, 5);
}

#define OUTPUTS 16
#define FRAME 1920u   // 20 ms of 48 kHz S16 mono in bytes
typedef struct {
    pa_mainloop *loop;
    pa_context *context;
    pa_stream *play, *mic;
    char source[512], sink[512];
    char outputs[OUTPUTS][512], labels[OUTPUTS][128];
    unsigned count;
    int valid_input;
    uint32_t source_id;
} Audio;

static int step(Audio *a) {
    return pa_mainloop_iterate(a->loop, 0, NULL) >= 0 &&
           PA_CONTEXT_IS_GOOD(pa_context_get_state(a->context));
}

static int finish(Audio *a, pa_operation *op) {
    if (!op) return 0;
    for (int i = 0; i < 200 && pa_operation_get_state(op) == PA_OPERATION_RUNNING; i++) {
        if (!step(a)) break;
        usleep(1000);
    }
    int ok = pa_operation_get_state(op) == PA_OPERATION_DONE;
    if (!ok) pa_operation_cancel(op);
    pa_operation_unref(op);
    return ok;
}

static void defaults(pa_context *c, const pa_server_info *i, void *data) {
    (void)c;
    Audio *a = data;
    if (!i) return;
    if (i->default_source_name && strlen(i->default_source_name) < sizeof a->source)
        strcpy(a->source, i->default_source_name);
    if (i->default_sink_name && strlen(i->default_sink_name) < sizeof a->sink)
        strcpy(a->sink, i->default_sink_name);
}

static void input(pa_context *c, const pa_source_info *i, int end, void *data) {
    (void)c;
    Audio *a = data;
    if (!end && i && i->monitor_of_sink == PA_INVALID_INDEX && i->name &&
        !strcmp(a->source, i->name)) {
        a->valid_input = 1;
        a->source_id = i->index;
    }
}

static void output(pa_context *c, const pa_sink_info *i, int end, void *data) {
    (void)c;
    Audio *a = data;
    if (end || !i || !i->name || a->count == OUTPUTS ||
        strlen(i->name) >= sizeof a->outputs[0]) return;
    unsigned n = a->count++;
    strcpy(a->outputs[n], i->name);
    snprintf(a->labels[n], sizeof a->labels[n], "%s",
             i->description && *i->description ? i->description : "Audio output");
}

static void close_stream(pa_stream **s) {
    if (*s) {
        pa_stream_disconnect(*s);
        pa_stream_unref(*s);
        *s = NULL;
    }
}

void pepper_pcm_close(Audio *a) {
    if (!a) return;
    close_stream(&a->mic);
    close_stream(&a->play);
    if (a->context) {
        pa_context_disconnect(a->context);
        pa_context_unref(a->context);
    }
    if (a->loop) pa_mainloop_free(a->loop);
    free(a);
}

static int ready(Audio *a, pa_stream *s) {
    for (int i = 0; i < 500 && step(a); i++) {
        pa_stream_state_t status = pa_stream_get_state(s);
        if (status == PA_STREAM_READY) return 1;
        if (!PA_STREAM_IS_GOOD(status)) break;
        usleep(1000);
    }
    return 0;
}

static pa_stream *stream(Audio *a, int event) {
    const pa_sample_spec spec = {PA_SAMPLE_S16NE, 48000, 1};
    pa_proplist *props = pa_proplist_new();
    pa_proplist_sets(props, PA_PROP_MEDIA_ROLE, event ? "event" : "phone");
    if (!event) pa_proplist_sets(props, "filter.want", "echo-cancel");
    pa_stream *s = pa_stream_new_with_proplist(a->context, event ? "Call sound" : "Call", &spec, NULL, props);
    pa_proplist_free(props);
    return s;
}

// Re-create rather than uncork input. Neither a muted fragment nor a packet
// captured under an old group roster can become audible after re-admission.
int pepper_pcm_input(Audio *a, int enabled) {
    close_stream(&a->mic);
    if (!enabled) return 1;
    a->valid_input = 0;
    if (!finish(a, pa_context_get_source_info_by_name(a->context, a->source, input, a)) ||
        !a->valid_input) return 0;
    const pa_buffer_attr attr = {3 * FRAME, UINT32_MAX, UINT32_MAX, UINT32_MAX, FRAME / 2};
    a->mic = stream(a, 0);
    return a->mic && !pa_stream_connect_record(a->mic, a->source, &attr,
               PA_STREAM_ADJUST_LATENCY | PA_STREAM_DONT_MOVE) &&
           ready(a, a->mic) && pa_stream_get_device_index(a->mic) == a->source_id;
}

// 0: inspect endpoints only. 1: accepted call. 2: output-only sound.
Audio *pepper_pcm_open(int mode) {
    Audio *a = calloc(1, sizeof *a);
    if (!a) return NULL;
    a->loop = pa_mainloop_new();
    if (!a->loop) goto fail;
    a->context = pa_context_new(pa_mainloop_get_api(a->loop), "Pepper");
    if (!a->context || pa_context_connect(a->context, NULL, PA_CONTEXT_NOAUTOSPAWN, NULL)) goto fail;
    for (int i = 0; i < 500 && pa_context_get_state(a->context) != PA_CONTEXT_READY; i++) {
        if (!step(a)) goto fail;
        usleep(1000);
    }
    if (pa_context_get_state(a->context) != PA_CONTEXT_READY ||
        !finish(a, pa_context_get_server_info(a->context, defaults, a)) || !*a->sink) goto fail;
    if (mode != 2 && (!*a->source ||
        !finish(a, pa_context_get_source_info_by_name(a->context, a->source, input, a)) ||
        !a->valid_input)) goto fail;
    if (mode == 0) return a;
    const pa_buffer_attr attr = {4 * FRAME, 2 * FRAME, FRAME, FRAME / 2, UINT32_MAX};
    a->play = stream(a, mode == 2);
    if (!a->play || pa_stream_connect_playback(a->play, NULL, &attr,
        PA_STREAM_ADJUST_LATENCY, NULL, NULL) || !ready(a, a->play)) goto fail;
    return a;
fail:
    pepper_pcm_close(a);
    return NULL;
}

int pepper_pcm_step(Audio *a) {
    return step(a) && pa_stream_get_state(a->play) == PA_STREAM_READY &&
        (!a->mic || (pa_stream_get_state(a->mic) == PA_STREAM_READY &&
                    pa_stream_get_device_index(a->mic) == a->source_id));
}

// One packet per read, bounded to the server buffer. On a hole, invalidate
// the Rust frame assembler rather than appending discontinuous fragments.
int pepper_pcm_read(Audio *a, int16_t *samples, size_t capacity) {
    if (!a->mic) return 0;
    const void *data = NULL;
    size_t size = 0;
    if (pa_stream_peek(a->mic, &data, &size)) return -1;
    if (!size) return 0;
    int valid = data && size <= capacity * 2 && size % 2 == 0;
    if (valid) memcpy(samples, data, size);
    if (pa_stream_drop(a->mic)) return -1;
    return valid ? (int)(size / 2) : -2;
}

int pepper_pcm_space(Audio *a) {
    size_t bytes = pa_stream_writable_size(a->play);
    return bytes == (size_t)-1 ? -1 : (int)((bytes < FRAME ? bytes : FRAME) / 2);
}

int pepper_pcm_write(Audio *a, const int16_t *samples, size_t count) {
    return count <= FRAME / 2 && !pa_stream_write(a->play, samples, count * 2,
                                                 NULL, 0, PA_SEEK_RELATIVE);
}

unsigned pepper_pcm_list(Audio *a) {
    a->count = 0;
    if (!finish(a, pa_context_get_sink_info_list(a->context, output, a))) a->count = 0;
    return a->count;
}

const char *pepper_pcm_label(Audio *a, unsigned index) {
    return index < a->count ? a->labels[index] : NULL;
}

int pepper_pcm_device(Audio *a) {
    const char *id = pa_stream_get_device_name(a->play);
    if (!id) return 0;
    if (strstr(id, "bluez")) return 1;
    if (strstr(id, "headphone") || strstr(id, "headset")) return 2;
    if (strstr(id, "analog-stereo") || strstr(id, "speaker")) return 3;
    return 0;
}

static void moved(pa_context *c, int ok, void *data) {
    (void)c;
    *(int *)data = ok;
}

int pepper_pcm_select(Audio *a, unsigned index) {
    if (index > a->count) return 0;
    int ok = 0;
    const char *name = index ? a->outputs[index-1] : "@DEFAULT_SINK@";
    a->count = 0;
    return finish(a, pa_context_move_sink_input_by_name(a->context,
           pa_stream_get_index(a->play), name, moved, &ok)) && ok;
}

void pepper_pcm_clear(Audio *a) {
    pa_operation *op = pa_stream_flush(a->play, NULL, NULL);
    if (op) pa_operation_unref(op);
}
