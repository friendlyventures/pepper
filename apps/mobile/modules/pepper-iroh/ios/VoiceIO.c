#include "VoiceIO.h"
#include <AudioToolbox/AudioToolbox.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// Hardware slices vary by device. The codec takes 20 ms mono frames at 48 kHz.
// No codec calls, locks, allocations or dispatches on either audio thread.
enum { frame = 960, maxSlice = 4096, capacity = 8192 };
typedef struct {
  _Atomic uint32_t read;
  // The high word is the mute generation. Publish the samples only if
  // the mute state hasn't changed since the audio callback began.
  _Atomic uint64_t written;
  int16_t samples[capacity];
} Samples;

struct PepperVoiceIO {
  AudioUnit unit;
  uint64_t handle;
  bool group;
  _Atomic bool discardMix;
  Samples capture, output;
  int16_t scratch[maxSlice];
  _Atomic uint32_t slice;
  _Atomic uint64_t inputAt, outputAt;
  _Atomic bool failed;
};

static uint32_t available(Samples *s) {
  // Only the low word is the wrapping sample counter.
  return (uint32_t)atomic_load(&s->written) - atomic_load(&s->read);
}

static void push(Samples *s, uint64_t start, const int16_t *samples, uint32_t count) {
  if (count > capacity - available(s)) return;
  uint32_t i = start % capacity;
  uint32_t first = count < capacity - i ? count : capacity - i;
  memcpy(s->samples + i, samples, first * sizeof(int16_t));
  memcpy(s->samples, samples + first, (count - first) * sizeof(int16_t));
  uint64_t end = (start & ~((uint64_t)UINT32_MAX)) | (uint32_t)(start + count);
  atomic_compare_exchange_strong(&s->written, &start, end);
}

static void pull(Samples *s, int16_t *samples, uint32_t count) {
  uint32_t n = available(s);
  if (n > count) n = count;
  uint32_t i = atomic_load(&s->read) % capacity;
  uint32_t first = n < capacity - i ? n : capacity - i;
  memcpy(samples, s->samples + i, first * sizeof(int16_t));
  memcpy(samples + first, s->samples, (n - first) * sizeof(int16_t));
  memset(samples + n, 0, (count - n) * sizeof(int16_t));
  atomic_fetch_add(&s->read, n);
}

static uint64_t now(void) {
  return clock_gettime_nsec_np(CLOCK_MONOTONIC);
}

static OSStatus capture(void *context, AudioUnitRenderActionFlags *flags,
                        const AudioTimeStamp *time, UInt32 bus, UInt32 n, AudioBufferList *unused) {
  PepperVoiceIO *io = context;
  if (n > maxSlice) {
    atomic_store(&io->failed, true);
    return kAudioUnitErr_TooManyFramesToProcess;
  }
  uint64_t start = atomic_load(&io->capture.written);
  AudioBufferList list = { .mNumberBuffers = 1, .mBuffers = {{1, n * sizeof(int16_t), io->scratch}} };
  OSStatus result = AudioUnitRender(io->unit, flags, time, 1, n, &list);
  if (result == noErr && list.mBuffers[0].mData && list.mBuffers[0].mDataByteSize == n * sizeof(int16_t)) {
    atomic_store(&io->inputAt, now());
    if (!((start >> 32) & 1))
      push(&io->capture, start, list.mBuffers[0].mData, n);
  }
  return result;
}

static OSStatus render(void *context, AudioUnitRenderActionFlags *flags,
                       const AudioTimeStamp *time, UInt32 bus, UInt32 n, AudioBufferList *output) {
  PepperVoiceIO *io = context;
  if (n > maxSlice || !output || output->mNumberBuffers != 1 || !output->mBuffers[0].mData ||
      output->mBuffers[0].mDataByteSize < n * sizeof(int16_t)) {
    atomic_store(&io->failed, true);
    return kAudio_ParamError;
  }
  atomic_store(&io->slice, n);
  atomic_store(&io->outputAt, now());
  // The render thread alone advances this read cursor. Discard any
  // buffered mix from a retired publication before the next output slice.
  if (atomic_exchange(&io->discardMix, false))
    atomic_store(&io->output.read, (uint32_t)atomic_load(&io->output.written));
  pull(&io->output, output->mBuffers[0].mData, n);
  return noErr;
}

// These functions share a serial worker with session teardown. Never play
// buffered audio after an interruption or send a backlog of old speech.
bool PepperVoicePump(PepperVoiceIO *io) {
  uint64_t input = atomic_load(&io->inputAt), output = atomic_load(&io->outputAt);
  uint64_t t = now();
  if (atomic_load(&io->failed) || t - input > 2000000000 || t - output > 2000000000) return false;
  int16_t pcm[frame];
  uint32_t buffered = available(&io->capture);
  if (buffered > maxSlice + frame) atomic_fetch_add(&io->capture.read, buffered - frame);
  while (available(&io->capture) >= frame) {
    pull(&io->capture, pcm, frame);
    if (!((atomic_load(&io->capture.written) >> 32) & 1)) {
      if (io->group) pepper_group_capture(io->handle, pcm, frame);
      else pepper_voice_capture(io->handle, pcm, frame);
    }
  }
  if (atomic_load(&io->discardMix)) return true;
  uint32_t target = atomic_load(&io->slice) + frame / 2;
  while (available(&io->output) < target) {
    bool ready = io->group ? pepper_group_playout(io->handle, pcm, frame)
                           : pepper_voice_playout(io->handle, pcm, frame);
    if (!ready) break;
    push(&io->output, atomic_load(&io->output.written), pcm, frame);
  }
  return true;
}

void PepperVoiceSetMute(PepperVoiceIO *io, bool muted) {
  if (((atomic_load(&io->capture.written) >> 32) & 1) == muted) return;
  atomic_fetch_add(&io->capture.written, UINT64_C(1) << 32);
  atomic_store(&io->capture.read, (uint32_t)atomic_load(&io->capture.written));
}

void PepperVoiceResetMix(PepperVoiceIO *io) {
  // Invalidate in-flight and queued microphone samples before adding an
  // audience. Preserve the mute bit and avoid restarting the audio unit.
  atomic_fetch_add(&io->capture.written, UINT64_C(2) << 32);
  atomic_store(&io->capture.read, (uint32_t)atomic_load(&io->capture.written));
  atomic_store(&io->discardMix, true);
}

void PepperVoiceStop(PepperVoiceIO *io) {
  if (io->unit) {
    AudioOutputUnitStop(io->unit);
    AudioUnitUninitialize(io->unit);
    AudioComponentInstanceDispose(io->unit);
  }
  free(io);
}

PepperVoiceIO *PepperVoiceStart(uint64_t handle, bool muted, bool group) {
  AudioComponentDescription desc = {
    .componentType = kAudioUnitType_Output,
    .componentSubType = kAudioUnitSubType_VoiceProcessingIO,
    .componentManufacturer = kAudioUnitManufacturer_Apple
  };
  AudioComponent component = AudioComponentFindNext(NULL, &desc);
  if (!component) return NULL;
  PepperVoiceIO *io = calloc(1, sizeof(*io));
  if (!io) return NULL;
  io->handle = handle;
  io->group = group;
  atomic_store(&io->capture.written, (uint64_t)muted << 32);
  atomic_store(&io->slice, frame / 2);
  AudioStreamBasicDescription format = {
    .mSampleRate = 48000, .mFormatID = kAudioFormatLinearPCM,
    .mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
    .mBytesPerPacket = 2, .mFramesPerPacket = 1, .mBytesPerFrame = 2,
    .mChannelsPerFrame = 1, .mBitsPerChannel = 16
  };
  UInt32 enable = 1;
  AURenderCallbackStruct mic = { capture, io }, speaker = { render, io };
  // Bus 1 supplies the processed microphone. All received audio goes through
  // bus 0 of the same unit to provide the echo canceller's reference.
  if (AudioComponentInstanceNew(component, &io->unit) ||
      AudioUnitSetProperty(io->unit, kAudioOutputUnitProperty_EnableIO,
                           kAudioUnitScope_Input, 1, &enable, sizeof(enable)) ||
      AudioUnitSetProperty(io->unit, kAudioUnitProperty_StreamFormat,
                           kAudioUnitScope_Output, 1, &format, sizeof(format)) ||
      AudioUnitSetProperty(io->unit, kAudioUnitProperty_StreamFormat,
                           kAudioUnitScope_Input, 0, &format, sizeof(format)) ||
      AudioUnitSetProperty(io->unit, kAudioOutputUnitProperty_SetInputCallback,
                           kAudioUnitScope_Global, 1, &mic, sizeof(mic)) ||
      AudioUnitSetProperty(io->unit, kAudioUnitProperty_SetRenderCallback,
                           kAudioUnitScope_Input, 0, &speaker, sizeof(speaker)) ||
      AudioUnitInitialize(io->unit)) {
    PepperVoiceStop(io);
    return NULL;
  }
  atomic_store(&io->inputAt, now());
  atomic_store(&io->outputAt, now());
  if (AudioOutputUnitStart(io->unit)) {
    PepperVoiceStop(io);
    return NULL;
  }
  return io;
}

#if TARGET_OS_OSX
// The output element belongs to this call. Never redirect system audio.
// Only the owning control queue can access the unit outside its callbacks.
uint32_t PepperVoiceOutput(PepperVoiceIO *io) {
  UInt32 device = 0, bytes = sizeof(device);
  if (!io->unit || AudioUnitGetProperty(io->unit, kAudioOutputUnitProperty_CurrentDevice,
                                       kAudioUnitScope_Global, 0, &device, &bytes)) return 0;
  return device;
}

bool PepperVoiceChooseOutput(PepperVoiceIO *io, uint32_t device) {
  if (!device || !io->unit) return false;
  if (PepperVoiceOutput(io) == device) return true;
  return !AudioUnitSetProperty(io->unit, kAudioOutputUnitProperty_CurrentDevice,
                               kAudioUnitScope_Global, 0, &device, sizeof(device)) &&
         PepperVoiceOutput(io) == device;
}
#endif
