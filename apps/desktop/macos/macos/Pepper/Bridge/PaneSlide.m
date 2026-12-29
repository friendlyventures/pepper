#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <React/RCTViewManager.h>

// Animate the pane's backing layer in the same transaction that mounts the
// chat. React lays out and focuses the destination once, and Core Animation
// advances the slide even while the transcript is busy on the JS thread.
@interface PepperPaneSlide : NSView
@property(nonatomic, copy) NSDictionary *motion;
@property(nonatomic, copy) RCTDirectEventBlock onSettled;
@end

@implementation PepperPaneSlide {
    CALayer *_shade;
}

- (BOOL)isFlipped { return YES; }

- (void)setMotion:(NSDictionary *)motion {
    if ([_motion isEqual:motion]) return;
    _motion = [motion copy];
    if (self.window) [self animatePane];
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (!self.window) return;
    self.wantsLayer = YES;
    [self animatePane];
}

- (void)animatePane {
    NSDictionary *motion = self.motion;
    CALayer *layer = self.layer;
    BOOL front = [motion[@"front"] boolValue];
    BOOL pop = [motion[@"pop"] boolValue];
    BOOL compact = [motion[@"compact"] boolValue];
    CGFloat travel = [motion[@"travel"] doubleValue];
    CGFloat start = pop ? 1 : 0;
    CGFloat end = 1 - start;
    CABasicAnimation *pending = (CABasicAnimation *)[layer animationForKey:@"pane"];
    if ([motion[@"reverse"] boolValue] && pending && travel) {
        // Until CA commits the first frame, the presentation layer still
        // reports the resting transform, even for a just-mounted chat.
        CALayer *visible = pending.beginTime ? layer.presentationLayer : nil;
        CGFloat offset = (visible ? visible.transform.m41 : [pending.fromValue doubleValue]) / travel;
        start = MAX(0, MIN(1, front ? 1 - offset : offset));
    }
    [layer removeAnimationForKey:@"pane"];
    [layer removeAnimationForKey:@"paneFade"];
    [_shade removeFromSuperlayer];
    _shade = nil;
    if (!travel) return;

    NSArray *curve = motion[@"curve"];
    CAMediaTimingFunction *ease = [CAMediaTimingFunction functionWithControlPoints:
        [curve[0] floatValue] :[curve[1] floatValue] :[curve[2] floatValue] :[curve[3] floatValue]];
    float fps = self.window.screen.maximumFramesPerSecond;
    // A zero duration would request CA's default quarter second on immediate Back.
    CFTimeInterval duration = MAX(0.001, [motion[@"duration"] doubleValue] / 1000 * fabs(end - start));
    void (^animate)(CALayer *, NSString *, NSString *, CGFloat, CGFloat) =
        ^(CALayer *target, NSString *key, NSString *path, CGFloat from, CGFloat to) {
            CABasicAnimation *animation = [CABasicAnimation animationWithKeyPath:path];
            animation.fromValue = @(from);
            animation.toValue = @(to);
            animation.timingFunction = ease;
            animation.duration = duration;
            if (fps > 60) animation.preferredFrameRateRange = CAFrameRateRangeMake(60, fps, fps);
            // Keep the departing layer out of sight until React unmounts it.
            animation.fillMode = kCAFillModeBoth;
            animation.removedOnCompletion = NO;
            [target addAnimation:animation forKey:key];
        };
    [CATransaction begin];
    if (front) {
        __weak PepperPaneSlide *weakSelf = self;
        [CATransaction setCompletionBlock:^{
            PepperPaneSlide *pane = weakSelf;
            if (pane.window && pane.motion == motion && pane.onSettled) {
                pane.onSettled(@{@"id": motion[@"id"]});
            }
        }];
    }
    animate(layer, @"pane", @"transform.translation.x", travel * (front ? 1 - start : start),
            travel * (front ? 1 - end : end));
    if (front && compact) {
        animate(layer, @"paneFade", @"opacity", start, end);
    } else if (!front && !compact) {
        _shade = [CALayer layer];
        _shade.frame = layer.bounds;
        _shade.autoresizingMask = kCALayerWidthSizable | kCALayerHeightSizable;
        _shade.backgroundColor = NSColor.blackColor.CGColor;
        _shade.zPosition = 1;
        [layer addSublayer:_shade];
        animate(_shade, @"dim", @"opacity", start * 60 / 255, end * 60 / 255);
    }
    [CATransaction commit];
}
@end

@interface PepperPaneSlideManager : RCTViewManager
@end

@implementation PepperPaneSlideManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(motion, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(onSettled, RCTDirectEventBlock)
- (NSView *)view { return [PepperPaneSlide new]; }
@end
