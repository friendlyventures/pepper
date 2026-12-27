#import <AppKit/AppKit.h>
#import <React/RCTViewManager.h>

// The footer joins the scroll view in the same AppKit layout transaction
// as the bubbles. Waiting for a JS content-size event exposes the first rows
// before the initial scroll, particularly when a photo changes the height.
@interface PepperTranscriptAnchor : NSView
@end

@implementation PepperTranscriptAnchor {
    CGFloat _bottom;
}

- (NSView *)hitTest:(NSPoint)point { return nil; }

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center removeObserver:self name:NSViewFrameDidChangeNotification object:nil];
    NSScrollView *scroll = self.enclosingScrollView;
    if (!self.window || !scroll.documentView) return;
    for (NSView *view in @[scroll.documentView, scroll.contentView]) {
        view.postsFrameChangedNotifications = YES;
        [center addObserver:self selector:@selector(pin:) name:NSViewFrameDidChangeNotification object:view];
    }
    [self pin:nil];
}

- (void)pin:(NSNotification *)notification {
    NSScrollView *scroll = self.enclosingScrollView;
    NSClipView *clip = scroll.contentView;
    if (clip.bounds.size.height <= 0) return;
    NSPoint offset = clip.bounds.origin;
    // A prepend can resize the document before React detaches the footer.
    // Leave that transaction to the list's visible-row anchor.
    CGFloat previous = _bottom;
    _bottom = MAX(0, scroll.documentView.frame.size.height - clip.bounds.size.height);
    if (notification && offset.y < previous - 20) return;
    if (fabs(offset.y - _bottom) < 0.5) return;
    [clip scrollToPoint:NSMakePoint(offset.x, _bottom)];
    [scroll reflectScrolledClipView:clip];
}
@end

@interface PepperTranscriptAnchorManager : RCTViewManager
@end

@implementation PepperTranscriptAnchorManager
RCT_EXPORT_MODULE()
- (NSView *)view { return [PepperTranscriptAnchor new]; }
@end

// Mount with the destination cell for the first layout transaction of a
// replaced page. The old page's content offset is meaningless on this one.
// Waiting for JS onLayout exposes one frame of unrelated messages.
@interface PepperJumpAnchor : NSView
@property(nonatomic) BOOL restoring;
@property(nonatomic) CGFloat topInset;
@property(nonatomic) CGFloat bottomInset;
@end

@implementation PepperJumpAnchor
- (NSView *)hitTest:(NSPoint)point { return nil; }

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center removeObserver:self name:NSViewFrameDidChangeNotification object:nil];
    NSScrollView *scroll = self.enclosingScrollView;
    if (!self.window || !scroll.documentView) return;
    // Fabric may install the anchor before sizing its cell and document.
    for (NSView *view = self; view && view != scroll; view = view.superview) {
        view.postsFrameChangedNotifications = YES;
        [center addObserver:self selector:@selector(centerRow:) name:NSViewFrameDidChangeNotification object:view];
    }
    [self centerRow:nil];
}

- (void)centerRow:(NSNotification *)notification {
    NSScrollView *scroll = self.enclosingScrollView;
    NSClipView *clip = scroll.contentView;
    CGFloat viewport = clip.bounds.size.height;
    if (!scroll.documentView || viewport <= 0 || self.bounds.size.height <= 0) return;
    NSRect row = [self convertRect:self.bounds toView:scroll.documentView];
    CGFloat above = _restoring ? 0 : MAX(0, (viewport - _topInset - _bottomInset - NSHeight(row)) / 2);
    CGFloat end = MAX(0, scroll.documentView.frame.size.height - viewport);
    CGFloat y = MIN(end, MAX(0, NSMinY(row) - _topInset - above));
    NSPoint origin = clip.bounds.origin;
    if (fabs(origin.y - y) < 0.5) return;
    [clip scrollToPoint:NSMakePoint(origin.x, y)];
    [scroll reflectScrolledClipView:clip];
}
@end

@interface PepperJumpAnchorManager : RCTViewManager
@end

@implementation PepperJumpAnchorManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(topInset, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(restoring, BOOL)
RCT_EXPORT_VIEW_PROPERTY(bottomInset, CGFloat)
- (NSView *)view { return [PepperJumpAnchor new]; }
@end

// The bottom of the portrait belongs to exactly one row of a sender run.
// Split the track between mounted cells so a long run can scroll past a
// FlatList page boundary without needing its last bubble to be mounted.
@interface PepperPortraitAnchor : NSView
@property(nonatomic) BOOL firstRow;
@property(nonatomic) BOOL lastRow;
@property(nonatomic) CGFloat bottomInset;
@property(nonatomic) CGFloat fadeStart;
@property(nonatomic) CGFloat fadeEnd;
@end

@implementation PepperPortraitAnchor
- (BOOL)isFlipped { return YES; }
- (NSView *)hitTest:(NSPoint)p { return nil; }

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center removeObserver:self];
    NSClipView *clip = self.enclosingScrollView.contentView;
    if (!self.window || !clip) return;
    self.wantsLayer = YES;
    for (NSView *view = self; view && view != clip.superview; view = view.superview) {
        view.postsFrameChangedNotifications = YES;
        [center addObserver:self selector:@selector(positionPortrait:) name:NSViewFrameDidChangeNotification object:view];
    }
    clip.postsBoundsChangedNotifications = YES;
    [center addObserver:self selector:@selector(positionPortrait:) name:NSViewBoundsDidChangeNotification object:clip];
    [self positionPortrait:nil];
}

- (void)didSetProps:(NSArray<NSString *> *)props { [self positionPortrait:nil]; }

- (void)positionPortrait:(NSNotification *)note {
    NSClipView *clip = self.enclosingScrollView.contentView;
    if (!clip || NSIsEmptyRect(self.frame)) return;
    CGFloat size = NSWidth(self.frame), height = NSHeight(self.frame);
    CGFloat top = NSMinY([self.superview convertRect:self.frame toView:clip]);
    CGFloat bottom = NSMaxY(clip.bounds) - _bottomInset - 8 - top;
    CGFloat available = MIN(bottom, height);
    BOOL hide = (_firstRow ? available <= _fadeEnd : bottom < size) || (!_lastRow && bottom >= height);
    if (self.hidden != hide) self.hidden = hide;
    if (hide) return;

    // Match portraitMotion on AppKit's scroll transaction. Scale the
    // contents about bottom center without moving Fabric's layout frame.
    CGFloat t = _firstRow && available < _fadeStart ? (_fadeStart - available) / (_fadeStart - _fadeEnd) : 0;
    CGFloat opacity = 1 - t * t * (3 - 2 * t);
    CGFloat scale = 1 - (1 - _fadeEnd / size) * t * t;
    if (self.alphaValue != opacity) self.alphaValue = opacity;
    NSRect bounds = NSMakeRect((size - size / scale) / 2, size - available / scale, size / scale, height / scale);
    if (!NSEqualRects(self.bounds, bounds)) self.bounds = bounds;
}
@end

@interface PepperPortraitAnchorManager : RCTViewManager
@end

@implementation PepperPortraitAnchorManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(firstRow, BOOL)
RCT_EXPORT_VIEW_PROPERTY(lastRow, BOOL)
RCT_EXPORT_VIEW_PROPERTY(bottomInset, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(fadeStart, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(fadeEnd, CGFloat)
- (NSView *)view { return [PepperPortraitAnchor new]; }
@end
