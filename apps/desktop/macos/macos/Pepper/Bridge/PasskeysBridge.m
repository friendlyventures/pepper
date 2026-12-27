#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(PepperPasskeys, NSObject)
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(accountId:(NSString *)nodeID handle:(NSString *)handle)
RCT_EXTERN_METHOD(create:(NSString *)nodeID options:(NSString *)options
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(get:(NSString *)nodeID options:(NSString *)options
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)
@end
