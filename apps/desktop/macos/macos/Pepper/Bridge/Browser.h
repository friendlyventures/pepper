#import <AppKit/AppKit.h>

@interface PepperBrowser : NSWindow
+ (void)confirm:(NSString *)title address:(NSString *)address inWindow:(NSWindow *)parent
    completion:(void (^)(BOOL))completion;
+ (BOOL)open:(NSString *)address inWindow:(NSWindow *)parent onClose:(void (^)(void))onClose;
@end
