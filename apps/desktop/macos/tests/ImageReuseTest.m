// From apps/desktop/macos after pod install:
// ui=node_modules/react-native-macos/ReactApple/Libraries/RCTUIKit
// xcrun clang -fobjc-arc -I "$ui" -include AppKit/AppKit.h -include QuartzCore/QuartzCore.h
//   -framework AppKit -framework QuartzCore -framework CoreImage "$ui/RCTUIImageView.m"
//   tests/ImageReuseTest.m -o /tmp/pepper-image-test && /tmp/pepper-image-test
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import "RCTUIImageView.h"

static void applyMask(NSView *view) {
  CAShapeLayer *mask = [CAShapeLayer layer];
  CGPathRef circle = CGPathCreateWithEllipseInRect(view.bounds, NULL);
  mask.path = circle;
  CGPathRelease(circle);
  view.layer.mask = mask;
}

// Fabric reuses a profile image view for a pin, then reapplies its round mask.
// Either implicit animation can show the old photo after the new one is set.
int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(-4000, -4000, 320, 480)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    NSView *pane = window.contentView;
    pane.wantsLayer = YES;
    RCTUIImageView *view = [[RCTUIImageView alloc] initWithFrame:NSMakeRect(0, 0, 96, 96)];
    [pane addSubview:view];
    [window orderBack:nil];
    view.image = [[NSImage alloc] initWithSize:view.bounds.size];
    applyMask(view);
    [CATransaction flush];

    [view.layer removeAllAnimations];
    [view removeFromSuperview];
    view.image = nil;
    view.frame = NSMakeRect(32, 339, 83, 83);
    NSImage *replacement = [[NSImage alloc] initWithSize:view.bounds.size];
    view.image = replacement;
    [pane addSubview:view];
    applyMask(view);
    [CATransaction flush];

    if (view.image != replacement || [view.layer animationForKey:@"contents"] ||
        [view.layer animationForKey:@"transition"]) {
      NSLog(@"Unexpected recycled image or transition: %@", view.layer.animationKeys);
      return 1;
    }
    return 0;
  }
}
