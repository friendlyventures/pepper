#pragma once
#include <stdbool.h>
#include <stdint.h>

// Exactly one field is set. Only json is owned by the caller.
typedef struct {
  char * _Nullable json;
  const char * _Nullable error;
} PepperIrohReply;

PepperIrohReply pepper_iroh_request(const char * _Nonnull endpoint_id,
                                      const char * _Nonnull json);
void pepper_iroh_network_change(void);
// Transfer IDs are local to this process and never sent to the node.
PepperIrohReply pepper_iroh_transfer(const char * _Nonnull endpoint_id,
                                     const char * _Nonnull json, uint64_t transfer_id);
double pepper_iroh_transfer_progress(uint64_t transfer_id);
// Signed RTT in microseconds. Positive is direct, negative is relay, zero is unknown.
double pepper_iroh_transfer_route(uint64_t transfer_id);
bool pepper_iroh_cancel_transfer(uint64_t transfer_id);
// Eligibility is local and synchronous. Run the blocking fetch off the UI thread.
bool pepper_link_eligible(const char * _Nonnull url);
// Returns owned UTF-8 JSON or NULL. Release with pepper_iroh_free.
char * _Nullable pepper_link_preview(const char * _Nonnull url);
void pepper_iroh_free(char * _Nonnull json);
