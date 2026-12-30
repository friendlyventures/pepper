// Native call fixture. Use the actual callbacks, but substitute generated PCM,
// fake transport handles and controllable connection completion for all I/O.
#include <AudioToolbox/AudioToolbox.h>
#include <assert.h>
#include <dispatch/dispatch.h>

static int16_t sample;
static bool raceMute;
static OSStatus fakeRender(void *, AudioUnitRenderActionFlags *, const AudioTimeStamp *, UInt32, UInt32, AudioBufferList *);
#define AudioUnitRender fakeRender
#define PepperVoiceStart unusedHardwareStart
#define PepperVoiceStop unusedHardwareStop
#include "../../../../mobile/modules/pepper-iroh/ios/VoiceIO.c"
#undef PepperVoiceStart
#undef PepperVoiceStop

static PepperVoiceIO *active;
static int starts, closes;
static dispatch_semaphore_t connecting, finish;
static dispatch_group_t transports;
static int16_t captured[frame];
static int frames;
static bool audioReady;

PepperVoiceIO *PepperVoiceStart(uint64_t handle, bool muted, bool group) {
  assert(!active);
  ++starts;
  active = calloc(1, sizeof(*active));
  active->inputAt = now();
  active->outputAt = now();
  active->handle = handle;
  active->group = group;
  PepperVoiceSetMute(active, muted);
  return active;
}

void PepperVoiceStop(PepperVoiceIO *io) {
  assert(active == io);
  active = NULL;
  unusedHardwareStop(io);
}

static OSStatus fakeRender(void *unit, AudioUnitRenderActionFlags *flags, const AudioTimeStamp *time,
                           UInt32 bus, UInt32 n, AudioBufferList *list) {
  assert(bus == 1);
  for (int i = 0; i < n; ++i) ((int16_t *)list->mBuffers[0].mData)[i] = sample;
  if (raceMute) {
    PepperVoiceSetMute(active, true);
    PepperVoiceSetMute(active, false);
  }
  return noErr;
}

bool pepper_voice_capture(uint64_t handle, const int16_t *pcm, size_t n) {
  assert(n == frame);
  memcpy(captured, pcm, sizeof(captured));
  ++frames;
  return true;
}

bool pepper_voice_playout(uint64_t handle, int16_t *pcm, size_t n) {
  assert(n == frame);
  if (!audioReady) return false;
  audioReady = false;
  memcpy(pcm, captured, sizeof(captured));
  return true;
}

void test_pcm(void) {
  PepperVoiceIO *io = PepperVoiceStart(1, false, false);
  for (int i = 0; i < 30; ++i) {
    sample = i + 1;
    for (int j = 0; j < 3; ++j) {
      assert(capture(io, NULL, NULL, 1, 320, NULL) == noErr);
      assert(PepperVoicePump(io));
    }
    assert(frames == i + 1);
    audioReady = true;
    assert(PepperVoicePump(io));
    int16_t out[512];
    AudioBufferList list = { .mNumberBuffers = 1, .mBuffers = {{1, sizeof(out), out}} };
    for (int j = 0; j < 2; ++j) {
      assert(render(io, NULL, NULL, 0, 512, &list) == noErr);
      for (int k = 0; k < 512; ++k) assert(out[k] == (j && k >= 448 ? 0 : sample));
    }
  }
  assert(capture(io, NULL, NULL, 1, 512, NULL) == noErr);
  PepperVoiceSetMute(io, true);
  assert(capture(io, NULL, NULL, 1, frame, NULL) == noErr);
  PepperVoiceSetMute(io, false);
  raceMute = true;
  assert(capture(io, NULL, NULL, 1, frame, NULL) == noErr);
  assert(PepperVoicePump(io) && frames == 30);
  raceMute = false;
  sample = -73;
  assert(capture(io, NULL, NULL, 1, frame, NULL) == noErr);
  assert(PepperVoicePump(io) && frames == 31);
  for (int k = 0; k < frame; ++k) assert(captured[k] == sample);
  io->inputAt = now() - 3000000000;
  assert(!PepperVoicePump(io));
  PepperVoiceStop(io);
  io = PepperVoiceStart(2, false, true);
  sample = 25;
  assert(capture(io, NULL, NULL, 1, frame, NULL) == noErr);
  audioReady = true;
  assert(PepperVoicePump(io) && frames == 32);
  assert(capture(io, NULL, NULL, 1, frame, NULL) == noErr);
  assert(available(&io->output) == frame);
  PepperVoiceResetMix(io);
  assert(PepperVoicePump(io) && frames == 32);
  int16_t output[frame];
  AudioBufferList list = { .mNumberBuffers = 1, .mBuffers = {{1, sizeof(output), output}} };
  assert(render(io, NULL, NULL, 0, frame, &list) == noErr);
  for (int k = 0; k < frame; ++k) assert(output[k] == 0);
  PepperVoiceStop(io);
  starts = 0;
  connecting = dispatch_semaphore_create(0);
  finish = dispatch_semaphore_create(0);
  transports = dispatch_group_create();
}

void wait_connecting(void) {
  assert(dispatch_semaphore_wait(connecting, dispatch_time(DISPATCH_TIME_NOW, 2*NSEC_PER_SEC)) == 0);
}
void unblock(void) { dispatch_semaphore_signal(finish); }
void wait_for_close(void) {
  assert(dispatch_group_wait(transports, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC)) == 0);
}
int start_count(void) { return starts; }
int close_count(void) { return closes; }
uint64_t pepper_voice_create(const char *id, bool caller) {
  dispatch_group_enter(transports);
  return 1 + closes;
}
char *pepper_voice_offer(uint64_t handle) { return strdup("local"); }
void pepper_iroh_free(char *json) { free(json); }
bool pepper_voice_connect(uint64_t handle, const char *offer) {
  if (!strcmp(offer, "delayed")) {
    dispatch_semaphore_signal(connecting);
    assert(dispatch_semaphore_wait(finish, dispatch_time(DISPATCH_TIME_NOW, 2*NSEC_PER_SEC)) == 0);
  }
  return true;
}
char *pepper_voice_home(uint64_t handle, const char *json) {
  assert(handle == 1 + closes && strlen(json) <= 4096);
  if (!strcmp(json, "{\"op\":\"status\"}")) return strdup("{\"route\":1}");
  if (!strcmp(json, "delayed")) {
    pepper_voice_connect(handle, "delayed");
    return strdup("{\"ok\":true}");
  }
  return NULL;
}
static uint64_t probed;
bool pepper_voice_probe(uint64_t handle, const char *paired, const char *offer) {
  assert(strlen(paired) == 64 && paired[0] == 'a');
  probed = handle;
  if (!strcmp(offer, "delayed")) return pepper_voice_connect(handle, offer);
  return !strcmp(offer, "home");
}
char *pepper_voice_confirm(uint64_t handle, const char *paired, const char *report) {
  assert(handle == probed && paired[0] == 'a');
  return !strcmp(report, "proof") ? strdup("observed") : NULL;
}
bool pepper_voice_connect_observed(uint64_t handle, const char *offer) {
  assert(handle == probed && !strcmp(offer, "peer"));
  return true;
}
bool pepper_voice_mute(uint64_t handle, bool muted) { return true; }
bool pepper_voice_alive(uint64_t handle) { return false; }
void pepper_voice_close(uint64_t handle) {
  ++closes;
  active = NULL;
  dispatch_group_leave(transports);
}

static _Atomic bool lateReservation;
static bool transportMuted;
uint64_t pepper_group_create(void) { dispatch_group_enter(transports); transportMuted = false; return 1000 + closes; }
char *pepper_group_offer(uint64_t handle, uint8_t slot, const char *id, bool caller) {
  assert(handle >= 1000 && (slot == 1 || slot == 2));
  if (slot == 1 && !caller) {
    // Revoke wins before this worker enters the reservation.
    pepper_voice_connect(handle, "delayed");
    atomic_store(&lateReservation, true);
  } else if (slot == 1) {
    assert(!atomic_load(&lateReservation));
  }
  return strdup("local");
}
bool pepper_group_connect(uint64_t handle, uint8_t slot, const char *id, const char *remote) {
  return pepper_voice_connect(handle, remote);
}
bool pepper_group_admit(uint64_t handle, const char *first, const char *second) {
  assert((!first || strlen(first) == 36) && (!second || strlen(second) == 36));
  return first || second;
}
bool pepper_group_revoke(uint64_t handle, uint8_t slot, const char *id) {
  if (slot == 1) atomic_store(&lateReservation, false);
  return true;
}
bool pepper_group_alive(uint64_t handle, uint8_t slot, const char *id) { return true; }
bool pepper_group_mute(uint64_t handle, bool muted) { transportMuted = muted; return true; }
bool group_mute_matches(bool muted) {
  assert(active && active->group);
  return transportMuted == muted && ((atomic_load(&active->capture.written) >> 32) & 1) == muted;
}
bool pepper_group_capture(uint64_t handle, const int16_t *pcm, size_t n) {
  assert(active && active->group);
  return pepper_voice_capture(handle, pcm, n);
}
bool pepper_group_playout(uint64_t handle, int16_t *pcm, size_t n) {
  assert(active && active->group);
  return pepper_voice_playout(handle, pcm, n);
}
void pepper_group_close(uint64_t handle) { assert(!active && handle >= 1000); ++closes; dispatch_group_leave(transports); }
