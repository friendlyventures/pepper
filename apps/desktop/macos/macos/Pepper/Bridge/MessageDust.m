#import <AppKit/AppKit.h>
#import <React/RCTBridgeModule.h>
#import <React/UIView+React.h>
#import <QuartzCore/QuartzCore.h>

// Each pixel belongs to just one of a handful of sparse planes per tile.
// Core Animation moves them independently without a view per particle, a
// display loop in JS, or copying message contents across the bridge.
static CALayer *Scatter(NSData *pixels, size_t width, size_t height, CGRect frame) {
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
                group.beginTime = 0.32 * x / width + arc4random_uniform(85) / 1000.0;
                drift.duration = turn.duration = fade.duration = group.duration;
                group.animations = @[drift, turn, fade];
                group.fillMode = kCAFillModeBackwards;
                [specks addAnimation:group forKey:@"drift"];
            }
        }
    }
    CGColorSpaceRelease(space);
    return cloud;
}

static NSView *FindBubble(NSView *root, NSString *identifier) {
    if ([root.accessibilityIdentifier isEqualToString:identifier]) return root;
    for (NSView *view in root.subviews) {
        NSView *found = FindBubble(view, identifier);
        if (found) return found;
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
    CGRect _frame;
    size_t _width, _height;
    NSData *_pixels;
    NSString *_scene, *_token, *_identifier;
    BOOL _confirmed;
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
    _pixels = nil;
    _scene = _token = _identifier = nil;
    _confirmed = NO;
    _rows = nil;
}

- (void)interrupted:(NSNotification *)note { [self clear]; }

RCT_EXPORT_METHOD(cancel:(NSString *)scene) {
    if ([_scene isEqualToString:scene]) [self clear];
}

RCT_EXPORT_METHOD(capture:(NSString *)identifier scene:(NSString *)scene
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) { resolve(nil); return; }
    NSWindow *window = NSApp.mainWindow;
    NSView *bubble = FindBubble(window.contentView, identifier);
    NSScrollView *scroll = bubble.enclosingScrollView;
    NSView *stage = scroll;
    while (stage && ![stage.accessibilityIdentifier hasPrefix:@"photo-drop:"]) stage = stage.superview;
    NSRect visible = VisiblePart(bubble);
    if (!stage.layer || !bubble.layer || NSIsEmptyRect(visible) || bubble.hiddenOrHasHiddenAncestor ||
        !(window.occlusionState & NSWindowOcclusionStateVisible)) { resolve(nil); return; }

    [self clear];
    _bubble = bubble;
    _stage = stage;
    _scene = scene;
    _identifier = identifier;
    _token = NSUUID.UUID.UUIDString;
    _frame = [stage convertRect:visible fromView:bubble];
    CGFloat scale = MIN(window.backingScaleFactor, sqrt(180000.0 / (visible.size.width * visible.size.height)));
    _width = MAX(1, round(visible.size.width * scale));
    _height = MAX(1, round(visible.size.height * scale));
    NSMutableData *bitmap = [NSMutableData dataWithLength:_width * _height * 4];
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(bitmap.mutableBytes, _width, _height, 8, _width * 4, space,
                                              (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!ctx) { [self clear]; resolve(nil); return; }
    CGContextTranslateCTM(ctx, 0, _height);
    CGContextScaleCTM(ctx, _width/visible.size.width, -(CGFloat)_height/visible.size.height);
    CGContextTranslateCTM(ctx, -visible.origin.x, -visible.origin.y);
    [bubble.layer renderInContext:ctx];
    CGContextRelease(ctx);
    _pixels = bitmap;

    // Record cell positions in viewport coordinates. The bottom anchor and
    // reading-back mode can move opposite sides of the deleted row.
    _rows = [NSMapTable weakToStrongObjectsMapTable];
    for (NSView *v = bubble; v && v != scroll.documentView; v = v.superview) {
        if (v.superview.subviews.count < 2) continue;
        for (NSView *row in v.superview.subviews) {
            if (row == v || !row.layer || row.frame.size.width < scroll.contentSize.width * 0.75) continue;
            NSInteger tag = row.reactTag.integerValue;
            if (!tag) continue;
            MessageDustPosition *position = [MessageDustPosition new];
            position.tag = tag;
            position.y = [stage convertRect:row.bounds fromView:row].origin.y;
            [_rows setObject:position forKey:row];
        }
    }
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
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if ([self->_token isEqual:token]) [self clear];
    });
    resolve(token);
}

RCT_EXPORT_METHOD(finish:(NSString *)token success:(BOOL)success) {
    if (![_token isEqual:token]) return;
    if (!success) { [self clear]; return; }
    _confirmed = YES;
    [self checkLayout];
}

- (void)checkLayout {
    NSView *stage = _stage;
    if (!stage.window || stage.hiddenOrHasHiddenAncestor || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        [self clear];
        return;
    }
    if (_bubble.window && [_bubble.accessibilityIdentifier isEqual:_identifier]) {
        if (!NSEqualRects(_frame, [stage convertRect:VisiblePart(_bubble) fromView:_bubble])) [self clear];
        return;
    }
    [self stopObservingLayout];
    NSString *token = _token;
    if (!_confirmed) {
        // A sync may remove the bubble before the local acknowledgement.
        // Only accept a result in the same frame, never replay it later.
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self->_confirmed && [self->_token isEqual:token]) [self clear];
        });
        return;
    }
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    _cloud = Scatter(_pixels, _width, _height, _frame);
    _pixels = nil;
    _cloud.beginTime = [stage.layer convertTime:CACurrentMediaTime() fromLayer:nil];
    [stage.layer addSublayer:_cloud];
    for (NSView *row in _rows) {
        // Fabric can recycle a date label into the empty-state title in
        // this same commit. Only the original React row should close the gap.
        MessageDustPosition *position = [_rows objectForKey:row];
        if (row.reactTag.integerValue != position.tag) continue;
        if (![row isDescendantOf:stage] || NSIsEmptyRect(VisiblePart(row))) continue;
        CGFloat dy = position.y - [stage convertRect:row.bounds fromView:row].origin.y;
        if (fabs(dy) < 1 || fabs(dy) > _frame.size.height + 120) continue;
        CABasicAnimation *move = [CABasicAnimation animationWithKeyPath:@"transform.translation.y"];
        move.fromValue = @(dy);
        move.toValue = @0;
        move.duration = 0.45;
        move.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.3333 :0.6667 :0.6667 :1];
        [row.layer addAnimation:move forKey:@"closeGap"];
    }
    [CATransaction commit];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1400 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if ([self->_token isEqual:token]) [self clear];
    });
}
@end
