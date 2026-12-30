#import <React/RCTBridgeModule.h>
#import <React/RCTViewManager.h>

@interface PepperCallVideo : NSView
@end

@interface PepperCallVideoManager : RCTViewManager
@end

@implementation PepperCallVideoManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(callId, NSString)
RCT_EXPORT_VIEW_PROPERTY(local, BOOL)
RCT_EXPORT_VIEW_PROPERTY(cameraOnly, BOOL)
RCT_EXPORT_VIEW_PROPERTY(contentFit, NSString)
- (NSView *)view {
  return [[PepperCallVideo alloc] initWithFrame:NSZeroRect];
}
@end

@interface RCT_EXTERN_MODULE(PepperIroh, NSObject)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(canPreview:(NSString *)href)
RCT_EXTERN_METHOD(preview:(NSString *)href
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(request:(NSString *)endpointID json:(NSString *)json
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(transfer:(NSString *)endpointID json:(NSString *)json transferID:(NSNumber *)transferID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(transferProgress:(NSNumber *)transferID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(transferRoute:(NSNumber *)transferID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cancelTransfer:(NSNumber *)transferID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(waitForChanges:(NSString *)endpointID token:(NSString *)token revision:(NSNumber *)revision
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceCameraAvailable:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceMediaPermission:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceOpenMedia:(NSString *)callID caller:(BOOL)caller
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceAdoptVisual:(NSString *)callID event:(NSString *)event
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceDetachVisual:(NSString *)callID event:(NSString *)event
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceCameraQuality:(NSString *)mode resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceCamera:(NSString *)callID enabled:(BOOL)enabled
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceScreen:(NSString *)callID enabled:(BOOL)enabled
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceVisualStatus:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupOpen:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupLease:(NSString *)callID remainingMs:(double)remainingMs
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupOffer:(NSString *)callID slot:(double)slot edgeId:(NSString *)edgeId caller:(BOOL)caller
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupConnect:(NSString *)callID slot:(double)slot edgeId:(NSString *)edgeId remote:(NSString *)remote
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupAdmit:(NSString *)callID first:(NSString *)first second:(NSString *)second muted:(BOOL)muted
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupAlive:(NSString *)callID slot:(double)slot edgeId:(NSString *)edgeId
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupRevoke:(NSString *)callID slot:(double)slot edgeId:(NSString *)edgeId
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupMute:(NSString *)callID muted:(BOOL)muted
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(groupClose:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voicePermission:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceOpen:(NSString *)callID caller:(BOOL)caller
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceProbe:(NSString *)callID paired:(NSString *)paired homeOffer:(NSString *)offer
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceConfirm:(NSString *)callID paired:(NSString *)paired report:(NSString *)report
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceHome:(NSString *)callID json:(NSString *)json
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceConnectObserved:(NSString *)callID remote:(NSString *)remote muted:(BOOL)muted
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceConnect:(NSString *)callID remoteOffer:(NSString *)offer muted:(BOOL)muted
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceMute:(NSString *)callID muted:(BOOL)muted
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceRingOffer:(NSString *)callID expiresAt:(NSNumber *)expiresAt video:(BOOL)video
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceRing:(NSString *)callID expiresAt:(NSNumber *)expiresAt
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceTone:(NSString *)callID cue:(NSString *)cue
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceChooseAudioRoute:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceAudioRoute:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceAlive:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceClose:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
@end
