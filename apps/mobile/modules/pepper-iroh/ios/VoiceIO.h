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

typedef struct PepperVoiceIO PepperVoiceIO;
PepperVoiceIO * _Nullable PepperVoiceStart(uint64_t handle, bool muted);
bool PepperVoicePump(PepperVoiceIO * _Nonnull io);
void PepperVoiceSetMute(PepperVoiceIO * _Nonnull io, bool muted);
void PepperVoiceStop(PepperVoiceIO * _Nonnull io);
