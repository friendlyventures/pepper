// From apps/desktop/macos after pod install:
// ui=node_modules/react-native-macos/ReactApple/Libraries/RCTUIKit
// xcrun clang -fobjc-arc -I "$ui" -include AppKit/AppKit.h -include QuartzCore/QuartzCore.h
//   -framework AppKit -framework QuartzCore -framework CoreImage "$ui/RCTUIImageView.m"
//   tests/ImageReuseTest.m -o /tmp/pepper-image-test && /tmp/pepper-image-test
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import "RCTUIImageView.h"

// A recycled Fabric image goes through A, detach, clear, remount and B.
// A contents animation can still show A when B is already the model image.
int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(-4000, -4000, 320, 480)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    NSView *pane = window.contentView;
    pane.wantsLayer = YES;
    RCTUIImageView *view = [[RCTUIImageView alloc] initWithFrame:NSMakeRect(0, 0, 84, 84)];
    [pane addSubview:view];
    // Core Animation only presents changes for a window attached to the compositor.
    [window orderBack:nil];
    view.image = [[NSImage alloc] initWithSize:view.bounds.size];
    [CATransaction flush];

    [view.layer removeAllAnimations];
    [view removeFromSuperview];
    view.image = nil;
    [pane addSubview:view];
    NSImage *replacement = [[NSImage alloc] initWithSize:view.bounds.size];
    view.image = replacement;
    [CATransaction flush];

    if (view.image != replacement || [view.layer animationForKey:@"contents"]) {
      NSLog(@"The previous image must not participate in the new owner's first frame");
      return 1;
    }
    return 0;
  }
}
