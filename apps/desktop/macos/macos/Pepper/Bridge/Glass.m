#import <AppKit/AppKit.h>
#import <React/RCTViewManager.h>

// Behind the React controls, never between their responder and the mouse.
@interface PepperGlass : NSView
@property(nonatomic) CGFloat radius;
@property(nonatomic) BOOL dark;
@property(nonatomic) BOOL buttonBezel;
@property(nonatomic) BOOL pressed;
@property(nonatomic) BOOL toolbarButton;
@end

// Only the React responder should participate in key-view traversal or
// accessibility. AppKit still manages the bezel and its highlight transition.
@interface PepperBezel : NSButton
@end

@implementation PepperBezel
- (BOOL)acceptsFirstResponder { return NO; }
- (BOOL)isAccessibilityElement { return NO; }
@end

@implementation PepperGlass {
    NSView *_material;
    NSTrackingArea *_cursorArea;
    CFRunLoopObserverRef _cursorObserver;
}

- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self
            selector:@selector(updateMaterial:) name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification
            object:nil];
        [self updateMaterial:nil];
    }
    return self;
}

- (NSView *)hitTest:(NSPoint)point { return nil; }

// Selectable NSTextViews can scroll behind the floating toolbar. Give each
// button its own cursor area, leaving the gaps and the composer to AppKit.
- (void)setToolbarButton:(BOOL)toolbarButton {
    if (_toolbarButton == toolbarButton) return;
    _toolbarButton = toolbarButton;
    if (toolbarButton) {
        _cursorArea = [[NSTrackingArea alloc] initWithRect:NSZeroRect
            options:NSTrackingMouseEnteredAndExited | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect
            owner:self userInfo:nil];
        [self addTrackingArea:_cursorArea];
    } else {
        [self stopTrackingCursor];
        [self removeTrackingArea:_cursorArea];
        _cursorArea = nil;
    }
}

- (void)stopTrackingCursor {
    if (!_cursorObserver) return;
    CFRunLoopObserverInvalidate(_cursorObserver);
    CFRelease(_cursorObserver);
    _cursorObserver = NULL;
}

- (void)viewWillMoveToWindow:(NSWindow *)window {
    [self stopTrackingCursor];
    [super viewWillMoveToWindow:window];
}

- (void)dealloc { [self stopTrackingCursor]; }

// A text view scrolling under a stationary pointer can set its I-beam
// after AppKit resolves cursor rectangles, even after a main-queue hop.
// Check at the end of event dispatch, only while hovering this button.
- (void)mouseEntered:(NSEvent *)event {
    if (!_cursorArea || event.trackingArea != _cursorArea || _cursorObserver) return;
    __weak PepperGlass *weakSelf = self;
    _cursorObserver = CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopBeforeWaiting, true, 0,
        ^(CFRunLoopObserverRef observer, CFRunLoopActivity activity) {
            [weakSelf updateToolbarCursor];
        });
    CFRunLoopAddObserver(CFRunLoopGetMain(), _cursorObserver, kCFRunLoopCommonModes);
}

- (void)mouseExited:(NSEvent *)event { [self stopTrackingCursor]; }

- (void)updateToolbarCursor {
    NSWindow *window = self.window;
    if (!window.isKeyWindow || self.hiddenOrHasHiddenAncestor) {
        [self stopTrackingCursor];
        return;
    }
    if (NSCursor.currentCursor == NSCursor.arrowCursor) return;
    NSPoint point = window.mouseLocationOutsideOfEventStream;
    if (!NSPointInRect([self convertPoint:point fromView:nil], self.visibleRect)) return;
    NSView *root = window.contentView;
    NSView *hit = [root hitTest:[root.superview convertPoint:point fromView:nil]];
    for (NSView *view = hit; view; view = view.superview) {
        if ([view.accessibilityIdentifier isEqualToString:@"conversation-toolbar"]) {
            [NSCursor.arrowCursor set];
            return;
        }
    }
}

- (void)updateMaterial:(NSNotification *)note {
    [_material removeFromSuperview];
    _material = nil;
    if (!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency) {
        if (@available(macOS 26.0, *)) {
            if (_buttonBezel) {
                PepperBezel *button = [[PepperBezel alloc] initWithFrame:self.bounds];
                button.title = @"";
                button.bezelStyle = NSBezelStyleGlass;
                button.controlSize = NSControlSizeLarge;
                button.focusRingType = NSFocusRingTypeNone;
                _material = button;
            } else {
                NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:self.bounds];
                glass.contentView = [NSView new];
                _material = glass;
            }
        }
    }
    if (!_material) {
        // Keep text readable on older systems and with Reduce Transparency.
        NSBox *box = [[NSBox alloc] initWithFrame:self.bounds];
        box.boxType = NSBoxCustom;
        box.fillColor = NSColor.controlBackgroundColor;
        box.borderColor = NSColor.separatorColor;
        box.borderWidth = 1;
        _material = box;
    }
    _material.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [self addSubview:_material];
    self.radius = _radius;
    self.pressed = _pressed;
}

- (void)setRadius:(CGFloat)radius {
    _radius = radius;
    if ([_material isKindOfClass:NSBox.class]) {
        ((NSBox *)_material).cornerRadius = radius;
    } else if (@available(macOS 26.0, *)) {
        if ([_material isKindOfClass:NSGlassEffectView.class]) {
            ((NSGlassEffectView *)_material).cornerRadius = radius;
        }
    }
}

- (void)setDark:(BOOL)dark {
    _dark = dark;
    self.appearance = [NSAppearance appearanceNamed:dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
}

- (void)setButtonBezel:(BOOL)buttonBezel {
    if (_buttonBezel == buttonBezel) return;
    _buttonBezel = buttonBezel;
    [self updateMaterial:nil];
}

- (void)setPressed:(BOOL)pressed {
    _pressed = pressed;
    if ([_material isKindOfClass:NSButton.class]) {
        [(NSButton *)_material highlight:pressed];
    } else if ([_material isKindOfClass:NSBox.class]) {
        ((NSBox *)_material).fillColor = pressed ? NSColor.selectedControlColor : NSColor.controlBackgroundColor;
    }
}
@end

@interface PepperGlassManager : RCTViewManager
@end

@implementation PepperGlassManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(radius, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(dark, BOOL)
RCT_EXPORT_VIEW_PROPERTY(buttonBezel, BOOL)
RCT_EXPORT_VIEW_PROPERTY(pressed, BOOL)
RCT_EXPORT_VIEW_PROPERTY(toolbarButton, BOOL)

- (NSView *)view { return [PepperGlass new]; }
@end
