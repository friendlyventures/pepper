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
@end
