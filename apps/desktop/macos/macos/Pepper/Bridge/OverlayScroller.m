#import <AppKit/AppKit.h>
#import <React/RCTViewManager.h>

// Fabric checks for NSScroller hits before dispatching clicks to full-width
// message rows. Overlay the clip view without changing its layout or insets.
@interface PepperOverlayScroller : NSScroller
@property(nonatomic, copy) NSColor *thumbColor;
@end

@implementation PepperOverlayScroller {
    NSView *_thumb;
    BOOL _hovered, _dragging;
    CGFloat _grab, _thumbOrigin;
}

- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        _thumb = [NSView new];
        _thumb.wantsLayer = YES;
        _thumb.layer.cornerRadius = 2;
        _thumb.alphaValue = 0;
        [self addSubview:_thumb];
        [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
            options:NSTrackingMouseEnteredAndExited | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect
            owner:self userInfo:nil]];
    }
    return self;
}

- (BOOL)isFlipped { return YES; }
- (void)drawRect:(NSRect)dirtyRect {}
- (NSView *)hitTest:(NSPoint)p {
    return !self.hidden && NSPointInRect(p, self.frame) ? self : nil;
}

- (void)attach:(NSScrollView *)scroll {
    [self removeFromSuperview];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center removeObserver:self];
    [NSObject cancelPreviousPerformRequestsWithTarget:self];
    _hovered = _dragging = NO;
    _thumb.alphaValue = 0;
    if (!scroll.documentView) return;
    [scroll addSubview:self positioned:NSWindowAbove relativeTo:nil];
    for (NSView *view in @[scroll.documentView, scroll.contentView]) {
        view.postsFrameChangedNotifications = YES;
        [center addObserver:self selector:@selector(refresh:) name:NSViewFrameDidChangeNotification object:view];
    }
    scroll.contentView.postsBoundsChangedNotifications = YES;
    [center addObserver:self selector:@selector(refresh:) name:NSViewBoundsDidChangeNotification object:scroll.contentView];
    [self refresh:nil];
}

- (void)refresh:(NSNotification *)note {
    NSScrollView *scroll = (NSScrollView *)self.superview;
    NSClipView *clip = scroll.contentView;
    CGFloat viewport = NSHeight(clip.bounds), content = NSHeight(scroll.documentView.frame);
    self.hidden = content <= viewport || viewport <= 26;
    if (self.hidden) return;
    self.frame = NSMakeRect(NSMaxX(clip.frame) - 10, NSMinY(clip.frame) + 3, 10, viewport - 6);
    CGFloat track = NSHeight(self.bounds);
    CGFloat height = MAX(20, floor(track * viewport / content));
    CGFloat fraction = MAX(0, MIN(1, NSMinY(clip.bounds) / (content - viewport)));
    _thumbOrigin = (track - height) * fraction;
    _thumb.frame = NSMakeRect(3, round(_thumbOrigin), 4, height);
    if ([note.name isEqual:NSViewBoundsDidChangeNotification]) [self reveal];
}

- (void)setThumbColor:(NSColor *)color {
    _thumbColor = [color copy];
    _thumb.layer.backgroundColor = color.CGColor;
}

- (void)setOpacity:(CGFloat)opacity {
    if (_thumb.alphaValue == opacity) return;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
        context.duration = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ? 0 : 0.15;
        self->_thumb.animator.alphaValue = opacity;
    }];
}

- (void)fade { [self setOpacity:0]; }
- (void)reveal {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(fade) object:nil];
    BOOL active = _hovered || _dragging;
    [self setOpacity:active ? 0.8 : 0.45];
    if (!active) [self performSelector:@selector(fade) withObject:nil afterDelay:1];
}

- (void)mouseEntered:(NSEvent *)event { _hovered = YES; [self reveal]; }
- (void)mouseExited:(NSEvent *)event { _hovered = NO; [self reveal]; }
- (void)scrollWheel:(NSEvent *)event { [self.superview scrollWheel:event]; }
- (void)mouseDown:(NSEvent *)event {
    CGFloat y = [self convertPoint:event.locationInWindow fromView:nil].y;
    NSRect thumb = _thumb.frame;
    _dragging = YES;
    [self reveal];
    if (y >= NSMinY(thumb) && y <= NSMaxY(thumb)) {
        // A rounded screen pixel can span many rows in a long transcript.
        _grab = y - _thumbOrigin;
        return;
    }
    _grab = NSHeight(thumb) / 2;
    [self mouseDragged:event];
}

- (void)mouseDragged:(NSEvent *)event {
    if (!_dragging || self.hidden) return;
    NSScrollView *scroll = (NSScrollView *)self.superview;
    NSClipView *clip = scroll.contentView;
    CGFloat travel = NSHeight(self.bounds) - NSHeight(_thumb.frame);
    if (travel <= 0) return;
    CGFloat y = [self convertPoint:event.locationInWindow fromView:nil].y - _grab;
    NSPoint origin = clip.bounds.origin;
    origin.y = MAX(0, MIN(1, y / travel)) * (NSHeight(scroll.documentView.frame) - NSHeight(clip.bounds));
    [clip scrollToPoint:origin];
    [scroll reflectScrolledClipView:clip];
}

- (void)mouseUp:(NSEvent *)event {
    _dragging = NO;
    _hovered = NSPointInRect([self convertPoint:event.locationInWindow fromView:nil], self.bounds);
    [self reveal];
}
@end

// A zero-layout child of each FlatList footer binds to its own scroll view,
// including when Fabric recycles it or replaces a page during a search jump.
@interface PepperScrollAnchor : NSView
@property(nonatomic, copy) NSColor *thumbColor;
@end

@implementation PepperScrollAnchor {
    PepperOverlayScroller *_bar;
}
- (NSView *)hitTest:(NSPoint)p { return nil; }
- (void)setThumbColor:(NSColor *)color {
    _thumbColor = [color copy];
    _bar.thumbColor = color;
}
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (!_bar) _bar = [[PepperOverlayScroller alloc] initWithFrame:NSMakeRect(0, 0, 10, 100)];
    _bar.thumbColor = self.thumbColor;
    [_bar attach:self.window ? self.enclosingScrollView : nil];
}
@end

@interface PepperScrollAnchorManager : RCTViewManager
@end
@implementation PepperScrollAnchorManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(thumbColor, UIColor)
- (NSView *)view { return [PepperScrollAnchor new]; }
@end
