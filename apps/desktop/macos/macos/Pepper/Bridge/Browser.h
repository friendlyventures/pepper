#import <AppKit/AppKit.h>

@interface PepperBrowser : NSWindow
+ (BOOL)open:(NSString *)address inWindow:(NSWindow *)parent onClose:(void (^)(void))onClose;
@end
