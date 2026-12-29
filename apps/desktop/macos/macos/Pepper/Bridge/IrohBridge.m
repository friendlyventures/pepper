#import <React/RCTBridgeModule.h>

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
RCT_EXTERN_METHOD(voiceAlive:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(voiceClose:(NSString *)callID
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
@end
