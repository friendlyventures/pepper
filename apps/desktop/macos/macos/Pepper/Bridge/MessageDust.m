#import <AppKit/AppKit.h>
#import <React/RCTBridgeModule.h>
#import <React/UIView+React.h>
#import <QuartzCore/QuartzCore.h>

// Each pixel belongs to just one of a handful of sparse planes per tile.
// Core Animation moves them independently without a view per particle, a
// display loop in JS, or copying message contents across the bridge.
static CALayer *MakeParticles(NSData *pixels, size_t width, size_t height, CGRect frame) {
    CALayer *cloud = [CALayer layer];
    cloud.frame = frame;
    // AppKit may reorder the scroll view's backing layer during the commit.
    cloud.zPosition = 1;
    enum { planes = 12 };
    const CGFloat sx = frame.size.width / width, sy = frame.size.height / height;
    const size_t stepX = MAX(ceil(22 / sx), ceil(width / 14.0));
    const size_t stepY = MAX(ceil(110 / sy), ceil(height / 4.0));
    const uint32_t *source = pixels.bytes;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    uint32_t seed = arc4random() | 1;
    for (size_t x = 0; x < width; x += stepX) {
        for (size_t y = 0; y < height; y += stepY) {
            size_t w = MIN(stepX, width - x), h = MIN(stepY, height - y);
            NSMutableData *images[planes];
            uint32_t *dest[planes];
            for (NSUInteger i = 0; i < planes; ++i) {
                images[i] = [NSMutableData dataWithLength:w * h * 4];
                dest[i] = images[i].mutableBytes;
            }
            for (size_t j = 0; j < h; ++j) {
                for (size_t k = 0; k < w; ++k) {
                    seed = 1664525 * seed + 1013904223;
                    dest[(seed >> 16) % planes][j*w + k] = source[(y+j)*width + x+k];
                }
            }
            for (NSUInteger i = 0; i < planes; ++i) {
                CGDataProviderRef provider = CGDataProviderCreateWithCFData((__bridge CFDataRef)images[i]);
                CGImageRef image = CGImageCreate(w, h, 8, 32, w * 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast,
                                                 provider, NULL, false, kCGRenderingIntentDefault);
                CGDataProviderRelease(provider);
                CALayer *specks = [CALayer layer];
                specks.frame = CGRectMake(x*sx, y*sy, w*sx, h*sy);
                specks.contents = (__bridge id)image;
                CGImageRelease(image);
                specks.magnificationFilter = kCAFilterNearest;
                specks.opacity = 0;
                [cloud addSublayer:specks];
            }
        }
    }
    CGColorSpaceRelease(space);
    return cloud;
}

// The snapshot can spend a commit waiting for Fabric to unmount the row.
// Animations with relative delays on that detached layer can expire against
// the system clock. Start them together only once the overlay is in place.
static void Scatter(CALayer *bubble, CFTimeInterval start) {
    for (CALayer *specks in bubble.sublayers) {
        CGFloat dx = (NSInteger)arc4random_uniform(89) - 28;
        CGFloat dy = (NSInteger)arc4random_uniform(115) - 92;
        CABasicAnimation *drift = [CABasicAnimation animationWithKeyPath:@"position"];
        drift.fromValue = [NSValue valueWithPoint:specks.position];
        drift.toValue = [NSValue valueWithPoint:NSMakePoint(specks.position.x + dx, specks.position.y + dy)];
        drift.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.24 :0.08 :0.66 :1];
        CABasicAnimation *turn = [CABasicAnimation animationWithKeyPath:@"transform.rotation"];
        turn.fromValue = @0;
        turn.toValue = @(dx * 0.01);
        CAKeyframeAnimation *fade = [CAKeyframeAnimation animationWithKeyPath:@"opacity"];
        fade.values = @[@1, @0.94, @0];
        fade.keyTimes = @[@0, @0.2, @1];
        CAAnimationGroup *group = [CAAnimationGroup animation];
        group.duration = (640 + arc4random_uniform(320)) / 1000.0;
        group.beginTime = start + 0.32 * CGRectGetMinX(specks.frame) / CGRectGetWidth(bubble.bounds) + arc4random_uniform(85) / 1000.0;
        drift.duration = turn.duration = fade.duration = group.duration;
        group.animations = @[drift, turn, fade];
        group.fillMode = kCAFillModeBackwards;
        [specks addAnimation:group forKey:@"drift"];
    }
}

static NSView *FindBubble(NSView *root, NSString *identifier) {
    NSString *name = root.accessibilityIdentifier;
    if ([name isEqualToString:identifier] ||
        ([name hasPrefix:@"dust:"] && [[name substringFromIndex:5] isEqualToString:identifier])) return root;
    for (NSView *view in root.subviews) {
        NSView *found = FindBubble(view, identifier);
        if (found) return found;
    }
    return nil;
}

// AVPlayerLayer omits video from software snapshots. Its cached poster
// is already sized and clipped for the bubble, even while playing.
static CALayer *HiddenClipPoster(CALayer *layer) {
    if (layer.hidden && layer.contents && [layer.name isEqualToString:@"PepperClipPoster"]) return layer;
    for (CALayer *child in layer.sublayers) {
        CALayer *poster = HiddenClipPoster(child);
        if (poster) return poster;
    }
    return nil;
}

// AppKit can report the entire clip view for a non-clipping React view.
static NSRect VisiblePart(NSView *view) {
    return NSIntersectionRect(view.bounds, view.visibleRect);
}

@interface MessageDustPosition : NSObject
@property (nonatomic) NSInteger tag;
@property (nonatomic) CGFloat y;
@end
@implementation MessageDustPosition
@end

@interface MessageDust : NSObject <RCTBridgeModule>
@end

@implementation MessageDust {
    __weak NSView *_bubble, *_stage;
    NSMapTable<NSView *, MessageDustPosition *> *_rows;
    CGFloat _span;
    NSTimeInterval _duration;
    CAMediaTimingFunction *_curve;
    NSString *_scene, *_token, *_identifier;
    CFRunLoopObserverRef _layout;
    CALayer *_cloud;
}
RCT_EXPORT_MODULE()
+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

- (void)stopObservingLayout {
    if (_layout) {
        CFRunLoopObserverInvalidate(_layout);
        CFRelease(_layout);
        _layout = NULL;
    }
}

- (void)clear {
    [self stopObservingLayout];
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [_cloud removeFromSuperlayer];
    for (NSView *row in _rows) [row.layer removeAnimationForKey:@"closeGap"];
    _cloud = nil;
    _scene = _token = _identifier = nil;
    _rows = nil;
}

- (void)interrupted:(NSNotification *)note { [self clear]; }

RCT_EXPORT_METHOD(cancel:(NSString *)scene) {
    if ([_scene isEqualToString:scene]) [self clear];
}

// Enqueued from React's pre-mutation snapshot. Only the removed, visible
// bubbles are rasterized. The image never leaves this layout transaction.
RCT_EXPORT_METHOD(removeRows:(NSArray<NSString *> *)identifiers scene:(NSString *)scene
                  duration:(double)duration curve:(NSArray<NSNumber *> *)curve) {
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion || curve.count != 4) return;
    NSWindow *window = NSApp.mainWindow;
    if (!(window.occlusionState & NSWindowOcclusionStateVisible)) return;

    NSView *bubble = nil;
    NSScrollView *scroll = nil;
    NSView *stage = nil;
    CALayer *cloud = [CALayer layer];
    CGFloat budget = 180000;
    CGFloat span = 0;
    for (NSString *identifier in identifiers) {
        NSView *item = FindBubble(window.contentView, identifier);
        if (!item.layer || item.hiddenOrHasHiddenAncestor) continue;
        NSRect visible = VisiblePart(item);
        if (NSIsEmptyRect(visible)) continue;
        if (!scroll) {
            scroll = item.enclosingScrollView;
            stage = scroll;
            while (stage && ![stage.accessibilityIdentifier hasPrefix:@"photo-drop:"]) stage = stage.superview;
            if (!stage.layer) return;
            cloud.frame = stage.bounds;
            cloud.zPosition = 1;
            bubble = item;
        }
        if (item.enclosingScrollView != scroll) continue;
        span += NSHeight(item.bounds) + 80;
        if (budget <= 0 || cloud.sublayers.count >= 8) continue;
        CGFloat scale = MIN(window.backingScaleFactor, sqrt(budget / (visible.size.width * visible.size.height)));
        size_t width = MAX(1, round(visible.size.width * scale));
        size_t height = MAX(1, round(visible.size.height * scale));
        budget -= width * height;
        NSMutableData *bitmap = [NSMutableData dataWithLength:width * height * 4];
        CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef ctx = CGBitmapContextCreate(bitmap.mutableBytes, width, height, 8, width * 4, space,
                                                  (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
        CGColorSpaceRelease(space);
        if (!ctx) continue;
        CGContextTranslateCTM(ctx, 0, height);
        CGContextScaleCTM(ctx, width/visible.size.width, -(CGFloat)height/visible.size.height);
        CGContextTranslateCTM(ctx, -visible.origin.x, -visible.origin.y);
        CALayer *poster = HiddenClipPoster(item.layer);
        if (poster) {
            [CATransaction begin];
            [CATransaction setDisableActions:YES];
            poster.hidden = NO;
            [item.layer renderInContext:ctx];
            poster.hidden = YES;
            [CATransaction commit];
        } else {
            [item.layer renderInContext:ctx];
        }
        CGContextRelease(ctx);
        [cloud addSublayer:MakeParticles(bitmap, width, height, [stage convertRect:visible fromView:item])];
    }
    if (!stage) return;

    _span = span;
    _duration = duration / 1000.0;
    _curve = [CAMediaTimingFunction functionWithControlPoints:curve[0].floatValue :curve[1].floatValue
                                                          :curve[2].floatValue :curve[3].floatValue];
    // Retarget an interrupted close from its visible position.
    NSMapTable<NSView *, MessageDustPosition *> *rows = [NSMapTable weakToStrongObjectsMapTable];
    for (NSView *v = bubble; v && v != scroll.documentView; v = v.superview) {
        if (v.superview.subviews.count < 2) continue;
        for (NSView *row in v.superview.subviews) {
            if (row == v || !row.layer || row.frame.size.width < scroll.contentSize.width * 0.75) continue;
            NSInteger tag = row.reactTag.integerValue;
            if (!tag) continue;
            MessageDustPosition *position = [MessageDustPosition new];
            position.tag = tag;
            position.y = [stage convertRect:row.bounds fromView:row].origin.y;
            if ([row.layer animationForKey:@"closeGap"]) {
                position.y += row.layer.presentationLayer.transform.m42;
            }
            [rows setObject:position forKey:row];
        }
    }
    [self clear];
    _bubble = bubble;
    _stage = stage;
    _rows = rows;
    _scene = scene;
    _token = NSUUID.UUID.UUIDString;
    _identifier = bubble.accessibilityIdentifier;
    _cloud = cloud;
    // Observe the final native geometry before Core Animation commits. A JS
    // timer or display link can expose one frame of the already-collapsed list.
    _layout = CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopBeforeWaiting | kCFRunLoopExit, true, 0,
        ^(CFRunLoopObserverRef observer, CFRunLoopActivity activity) { [self checkLayout]; });
    CFRunLoopAddObserver(CFRunLoopGetMain(), _layout, kCFRunLoopCommonModes);
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:self selector:@selector(interrupted:) name:NSScrollViewWillStartLiveScrollNotification object:scroll];
    [center addObserver:self selector:@selector(interrupted:) name:NSWindowWillStartLiveResizeNotification object:window];
    [center addObserver:self selector:@selector(interrupted:) name:NSWindowDidResignKeyNotification object:window];
    NSString *token = _token;
    // Start the stale-capture timeout once the main queue has had a chance
    // to drain. A slow frame can otherwise expire it before Fabric mounts
    // the removal. The layout observer still animates at the first commit.
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self->_layout || ![self->_token isEqual:token]) return;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            if (self->_layout && [self->_token isEqual:token]) [self clear];
        });
    });
}

- (void)checkLayout {
    NSView *stage = _stage;
    if (!stage.window || stage.hiddenOrHasHiddenAncestor || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        [self clear];
        return;
    }
    if (_bubble.window && [_bubble.accessibilityIdentifier isEqual:_identifier]) return;
    [self stopObservingLayout];
    NSString *token = _token;
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    [stage.layer addSublayer:_cloud];
    CFTimeInterval start = [_cloud convertTime:CACurrentMediaTime() fromLayer:nil];
    for (CALayer *bubble in _cloud.sublayers) Scatter(bubble, start);
    for (NSView *row in _rows) {
        // Fabric can recycle a date label into the empty-state title in
        // this same commit. Only the original React row should close the gap.
        MessageDustPosition *position = [_rows objectForKey:row];
        if (row.reactTag.integerValue != position.tag) continue;
        if (![row isDescendantOf:stage] || NSIsEmptyRect(VisiblePart(row))) continue;
        CGFloat dy = position.y - [stage convertRect:row.bounds fromView:row].origin.y;
        if (fabs(dy) < 1 || fabs(dy) > _span + 40) continue;
        CABasicAnimation *move = [CABasicAnimation animationWithKeyPath:@"transform.translation.y"];
        move.fromValue = @(dy);
        move.toValue = @0;
        move.duration = _duration;
        move.timingFunction = _curve;
        [row.layer addAnimation:move forKey:@"closeGap"];
    }
    [CATransaction commit];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1400 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if ([self->_token isEqual:token]) [self clear];
    });
}
@end
