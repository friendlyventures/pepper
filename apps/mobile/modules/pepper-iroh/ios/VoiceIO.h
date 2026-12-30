#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>

// Shared Rust transport ABI. Release offer, confirm and home results with pepper_iroh_free.
uint64_t pepper_voice_create(const char * _Nonnull callID, bool caller);
char * _Nullable pepper_voice_offer(uint64_t handle);
bool pepper_voice_probe(uint64_t handle, const char * _Nonnull paired, const char * _Nonnull homeOffer);
char * _Nullable pepper_voice_confirm(uint64_t handle, const char * _Nonnull paired, const char * _Nonnull report);
char * _Nullable pepper_voice_home(uint64_t handle, const char * _Nonnull json);
bool pepper_voice_connect_observed(uint64_t handle, const char * _Nonnull remoteOffer);
bool pepper_voice_connect(uint64_t handle, const char * _Nonnull remoteOffer);
bool pepper_voice_capture(uint64_t handle, const int16_t * _Nonnull samples, size_t count);
bool pepper_voice_playout(uint64_t handle, int16_t * _Nonnull samples, size_t count);
bool pepper_voice_alive(uint64_t handle);
bool pepper_voice_mute(uint64_t handle, bool muted);
void pepper_voice_close(uint64_t handle);

// One group mixer with independent authenticated edges. The offer result
// is owned by the caller. A vacant slot is NULL, never a fabricated ID.
uint64_t pepper_group_create(void);
char * _Nullable pepper_group_offer(uint64_t handle, uint8_t slot, const char * _Nonnull edge, bool caller);
bool pepper_group_connect(uint64_t handle, uint8_t slot, const char * _Nonnull edge, const char * _Nonnull remote);
bool pepper_group_admit(uint64_t handle, const char * _Nullable first, const char * _Nullable second);
bool pepper_group_alive(uint64_t handle, uint8_t slot, const char * _Nonnull edge);
bool pepper_group_revoke(uint64_t handle, uint8_t slot, const char * _Nonnull edge);
bool pepper_group_mute(uint64_t handle, bool muted);
bool pepper_group_capture(uint64_t handle, const int16_t * _Nonnull samples, size_t count);
bool pepper_group_playout(uint64_t handle, int16_t * _Nonnull samples, size_t count);
void pepper_group_close(uint64_t handle);

// Rust visual::Metadata, repr(C). Video packets stay in native memory.
typedef struct {
  uint64_t generation, epoch, timestamp_us;
  uint16_t width, height;
  uint8_t kind, keyframe;
} PepperVideoMetadata;
_Static_assert(sizeof(PepperVideoMetadata) == 32 && offsetof(PepperVideoMetadata, keyframe) == 29,
               "Invalid video metadata layout");
char * _Nullable pepper_voice_video(uint64_t handle, const char * _Nonnull json);
bool pepper_voice_video_send(uint64_t handle, const PepperVideoMetadata * _Nonnull meta,
                             const uint8_t * _Nonnull data, size_t length);
size_t pepper_voice_video_read(uint64_t handle, PepperVideoMetadata * _Nonnull meta,
                               uint8_t * _Nonnull data, size_t capacity);

typedef struct PepperVoiceIO PepperVoiceIO;
PepperVoiceIO * _Nullable PepperVoiceStart(uint64_t handle, bool muted, bool group);
bool PepperVoicePump(PepperVoiceIO * _Nonnull io);
void PepperVoiceSetMute(PepperVoiceIO * _Nonnull io, bool muted);
void PepperVoiceResetMix(PepperVoiceIO * _Nonnull io);
void PepperVoiceStop(PepperVoiceIO * _Nonnull io);

#include <TargetConditionals.h>
#if TARGET_OS_OSX
uint32_t PepperVoiceOutput(PepperVoiceIO * _Nonnull io);
bool PepperVoiceChooseOutput(PepperVoiceIO * _Nonnull io, uint32_t device);
#endif
#if TARGET_OS_IOS
// The ring engine exclusively owns its voice handle. Only borrow it for
// PepperVoiceStart while CallKit is active. Release status with pepper_iroh_free.
uint64_t pepper_ring_open(const char * _Nonnull owner, const char * _Nonnull credential,
                          const char * _Nonnull event, uint64_t expires_at_ms);
char * _Nullable pepper_ring_status(uint64_t handle);
bool pepper_ring_presented(uint64_t handle);
bool pepper_ring_answer(uint64_t handle);
bool pepper_ring_decline(uint64_t handle);
uint64_t pepper_ring_audio(uint64_t handle, bool active, bool muted);
void pepper_ring_close(uint64_t handle);
#endif
