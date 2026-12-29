#import "MacWindow.h"
#import "Bridge/Iroh.h"
#import <CoreImage/CoreImage.h>
#import <Network/Network.h>
#import <QuartzCore/QuartzCore.h>
#import <React/RCTViewManager.h>

@interface PepperLinkCodeManager : RCTViewManager
@end

@implementation PepperLinkCodeManager
RCT_EXPORT_MODULE()

- (NSView *)view {
  NSView *view = [NSView new];
  view.wantsLayer = YES;
  view.layer.magnificationFilter = kCAFilterNearest;
  return view;
}

// Keep short-lived sign-in codes out of the image cache. Render one pixel
// per module and let the layer scale the grid without smoothing the edges.
RCT_CUSTOM_VIEW_PROPERTY(link, NSString, NSView) {
  NSString *link = [RCTConvert NSString:json];
  CIImage *code = link.length ? [CIFilter filterWithName:@"CIQRCodeGenerator" withInputParameters:@{
    @"inputMessage": [link dataUsingEncoding:NSUTF8StringEncoding],
    @"inputCorrectionLevel": @"M"
  }].outputImage : nil;
  CGImageRef image = code ? [[CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer: @YES}]
    createCGImage:code fromRect:code.extent] : NULL;
  view.layer.contents = (__bridge id)image;
  if (image) CGImageRelease(image);
}
@end

@interface PepperClipSurfaceManager : RCTViewManager
@end

@implementation PepperClipSurfaceManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(uri, NSString)
RCT_EXPORT_VIEW_PROPERTY(gallery, NSString)
RCT_EXPORT_VIEW_PROPERTY(photoKey, NSString)
RCT_EXPORT_VIEW_PROPERTY(posterAccount, NSString)
RCT_EXPORT_VIEW_PROPERTY(deferred, BOOL)
RCT_EXPORT_VIEW_PROPERTY(hdrSize, NSInteger)
RCT_EXPORT_VIEW_PROPERTY(loading, BOOL)
RCT_EXPORT_VIEW_PROPERTY(loop, BOOL)
RCT_EXPORT_VIEW_PROPERTY(playing, BOOL)
RCT_EXPORT_VIEW_PROPERTY(muted, BOOL)
RCT_EXPORT_VIEW_PROPERTY(onPlaybackEnd, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onReplayDuration, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onDecodeError, RCTDirectEventBlock)
- (NSView *)view { return [(id<MacPhotoPicking>)NSApp.delegate makeClipSurface]; }
@end

@interface PepperMessageAnchorManager : RCTViewManager
@end

@implementation PepperMessageAnchorManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(menuOptions, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(onMessageAction, RCTDirectEventBlock)
- (NSView *)view { return [(id<MacPhotoPicking>)NSApp.delegate makeMessageAnchor]; }
@end

@interface PepperGifHintManager : RCTViewManager
@end

@implementation PepperGifHintManager
RCT_EXPORT_MODULE()
- (NSView *)view { return [(id<MacPhotoPicking>)NSApp.delegate makeGifHint]; }
@end

@interface PepperGifPreviewManager : RCTViewManager
@end

@implementation PepperGifPreviewManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(uri, NSString)
RCT_EXPORT_VIEW_PROPERTY(holdMs, double)
RCT_EXPORT_VIEW_PROPERTY(fadeMs, double)
RCT_EXPORT_VIEW_PROPERTY(onQuickPick, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onPreviewReady, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onDecodeError, RCTDirectEventBlock)
- (NSView *)view { return [(id<MacPhotoPicking>)NSApp.delegate makeGifPreview]; }
@end

@interface PepperPhotoDeckManager : RCTViewManager
@end

@implementation PepperPhotoDeckManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(motion, NSString)
RCT_EXPORT_VIEW_PROPERTY(joinColor, UIColor)
RCT_EXPORT_VIEW_PROPERTY(cardColor, UIColor)
RCT_EXPORT_VIEW_PROPERTY(selection, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(sources, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(onDecodeError, RCTDirectEventBlock)
- (NSView *)view { return [(id<MacPhotoPicking>)NSApp.delegate makePhotoDeck]; }
@end

static id<MacPhotoDeck> findDeck(NSView *view) {
  if ([view conformsToProtocol:@protocol(MacPhotoDeck)]) return (id<MacPhotoDeck>)view;
  for (NSView *child in view.subviews) {
    id<MacPhotoDeck> deck = findDeck(child);
    if (deck) return deck;
  }
  return nil;
}

@interface PepperPhotoSurfaceManager : RCTViewManager
@end

@implementation PepperPhotoSurfaceManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(source, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(gallery, NSString)
RCT_EXPORT_VIEW_PROPERTY(onDecodeError, RCTDirectEventBlock)

- (NSView *)view { return [(id<MacPhotoPicking>)NSApp.delegate makePhotoSurface]; }
@end

@interface PepperFlightPhotoManager : RCTViewManager
@end

@implementation PepperFlightPhotoManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(uri, NSString)
- (NSView *)view { return [(id<MacPhotoPicking>)NSApp.delegate makeFlightPhoto]; }
@end

// Clip the circle at the edge of the detail pane, including beside the avatar
// rail. This view never participates in React's layout or mouse handling.
@interface BackCue : NSView
- (void)reveal:(CGFloat)progress;
- (void)finish:(BOOL)commit compactTransition:(BOOL)shortSlide;
@end

@implementation BackCue {
  NSView *_disc;
}
- (NSView *)hitTest:(NSPoint)point { return nil; }

- (instancetype)initWithFrame:(NSRect)frame {
  if (!(self = [super initWithFrame:frame])) return nil;
  self.wantsLayer = YES;
  self.clipsToBounds = YES;
  _disc = [[NSView alloc] initWithFrame:NSMakeRect(-84, 0, 84, 84)];
  _disc.wantsLayer = YES;
  _disc.layer.cornerRadius = 42;
  _disc.layer.backgroundColor = [NSColor colorWithWhite:0.06 alpha:0.60].CGColor;
  NSImageView *arrow = [[NSImageView alloc] initWithFrame:NSMakeRect(47, 27, 30, 30)];
  arrow.image = [NSImage imageWithSystemSymbolName:@"arrow.left" accessibilityDescription:nil];
  arrow.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:24 weight:NSFontWeightBold];
  arrow.contentTintColor = NSColor.whiteColor;
  [_disc addSubview:arrow];
  [self addSubview:_disc];
  return self;
}

- (void)reveal:(CGFloat)progress {
  [_disc setFrameOrigin:NSMakePoint(-84 + 42 * progress, 0)];
  _disc.alphaValue = progress;
}

- (void)finish:(BOOL)commit compactTransition:(BOOL)shortSlide {
  if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
    [self removeFromSuperview];
    return;
  }
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
    context.duration = commit ? (shortSlide ? 0.155 : 0.240) : 0.12;
    // Approximate the same quarter circle as the full-width pane slide.
    context.timingFunction = commit && !shortSlide
      ? [CAMediaTimingFunction functionWithControlPoints:0 :0.552285 :0.447715 :1]
      : [CAMediaTimingFunction functionWithControlPoints:0.16 :0.8 :0.28 :1];
    if (commit) {
      CGFloat x = shortSlide ? NSMinX(self.frame) + 12 : NSMaxX(self.superview.bounds);
      [self.animator setFrameOrigin:NSMakePoint(x, NSMinY(self.frame))];
      if (shortSlide) self.animator.alphaValue = 0;
    } else {
      [self->_disc.animator setFrameOrigin:NSMakePoint(-84, 0)];
      self.animator.alphaValue = 0;
    }
  } completionHandler:^{ [self removeFromSuperview]; }];
}
@end

@interface MacWindow ()
+ (void)focusChanged;
@end

// Presence has its own idle clock. Read receipts and notification delivery
// use the same immediate window, application and display lifecycle instead.
@interface DesktopActivity : NSObject
- (instancetype)initWithWindow:(NSWindow *)window;
- (void)observe:(MacWindow *)listener;
- (BOOL)canReadTranscript;
@end

@implementation DesktopActivity {
  __weak NSWindow *_window;
  __weak MacWindow *_listener;
  BOOL _sleeping, _screensAsleep, _sessionAway;
  BOOL _visible;
  NSString *_last;
  NSTimer *_timer;
}

- (instancetype)initWithWindow:(NSWindow *)window {
  if (!(self = [super init])) return nil;
  _window = window;
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  for (NSString *name in @[NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification,
                           NSWindowDidChangeOcclusionStateNotification, NSWindowDidMiniaturizeNotification,
                           NSWindowDidDeminiaturizeNotification]) {
    [center addObserver:self selector:@selector(changed:) name:name object:window];
  }
  for (NSString *name in @[NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification,
                           NSApplicationDidHideNotification, NSApplicationDidUnhideNotification]) {
    [center addObserver:self selector:@selector(changed:) name:name object:NSApp];
  }
  // Keep these flags even before React finishes restoring a session. Waking
  // the machine alone doesn't mean its display or login session has returned.
  for (NSString *name in @[NSWorkspaceWillSleepNotification, NSWorkspaceDidWakeNotification,
                           NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
                           NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceSessionDidBecomeActiveNotification]) {
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(changed:) name:name object:nil];
  }
  return self;
}

- (void)changed:(NSNotification *)note {
  NSString *name = note.name;
  if ([name isEqual:NSWorkspaceWillSleepNotification]) _sleeping = YES;
  if ([name isEqual:NSWorkspaceDidWakeNotification]) _sleeping = NO;
  if ([name isEqual:NSWorkspaceScreensDidSleepNotification]) _screensAsleep = YES;
  if ([name isEqual:NSWorkspaceScreensDidWakeNotification]) _screensAsleep = NO;
  if ([name isEqual:NSWorkspaceSessionDidResignActiveNotification]) _sessionAway = YES;
  if ([name isEqual:NSWorkspaceSessionDidBecomeActiveNotification]) _sessionAway = NO;
  // The chat can remain visible when Pepper loses activation. Do not
  // wait for a key-window or occlusion change to suspend read receipts.
  [MacWindow focusChanged];
  [self sample];
}

- (BOOL)showing {
  return !_sleeping && !_screensAsleep && !_sessionAway && !NSApp.isHidden &&
      _window.isVisible && !_window.isMiniaturized;
}

- (BOOL)canReadTranscript {
  return self.showing && NSApp.isActive && _window.isKeyWindow &&
      (_window.occlusionState & NSWindowOcclusionStateVisible);
}

- (void)observe:(MacWindow *)listener {
  _listener = listener;
  _last = nil;
  [self sample];
}

- (void)sample {
  [_timer invalidate];
  _timer = nil;
  if (!_listener) return;
  NSWindow *window = _window;
  NSString *state = @"inactive";
  BOOL showing = self.showing;
  // A visible chat can be blurred or idle. Neither should freeze its indicators.
  BOOL visible = showing && (window.occlusionState & NSWindowOcclusionStateVisible);
  if (!_last || visible != _visible) {
    _visible = visible;
    [_listener sendEventWithName:@"PepperWindowVisible" body:@(visible)];
  }
  if (showing) {
    if (!NSApp.isActive || !window.isKeyWindow) {
      state = @"blurred";
    } else if (visible) {
      // Ask only for elapsed system idle time. Check again at the earliest
      // possible idle deadline, or once per second until input resumes.
      CFTimeInterval idle = CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateCombinedSessionState,
                                                                   kCGAnyInputEventType);
      if (idle < 30) state = @"focused";
      __weak DesktopActivity *weakSelf = self;
      _timer = [NSTimer timerWithTimeInterval:idle < 30 ? 30 - idle : 1 repeats:NO
                                      block:^(NSTimer *timer) { [weakSelf sample]; }];
      [NSRunLoop.mainRunLoop addTimer:_timer forMode:NSRunLoopCommonModes];
    }
  }
  if (![_last isEqual:state]) {
    _last = state;
    [_listener sendEventWithName:@"PepperDesktopActivity" body:state];
  }
}
@end

// Let AppKit handle dragging and the user's title-bar double-click action.
@interface PepperWindowTitle : NSView
@end

@implementation PepperWindowTitle
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

// The gallery is a separate borderless panel. Its copy of the title-bar
// indicator must leave the underlying photo's gestures alone.
@interface PepperRouteDot : NSImageView
@end

@implementation PepperRouteDot
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

@implementation MacWindow {
  nw_path_monitor_t _network;
  NSDictionary *_viewerCall;
  NSAlert *_callPrivacy;
  CGFloat _paneWidth;
  BOOL _shortSlide;
  BOOL _tracking;
  CGFloat _distance;
  BackCue *_cue;
  NSString *_transcript;
  BOOL _showingTimes;
  BOOL _pagingAlbum;
  __weak id<MacPhotoDeck> _deck;
}
RCT_EXPORT_MODULE()

static __weak MacWindow *current;
static __weak NSWindow *conversation;
static __weak NSTextField *windowTitle;
static NSInteger windowUnread;
static __weak PepperRouteDot *windowRoute;
static __weak PepperRouteDot *viewerRoute;
static DesktopActivity *activity;
static NSMutableArray<NSURL *> *pendingURLs;

+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
- (instancetype)init { return [super initWithDisabledObservation]; }

RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(uses24HourClock) {
  NSString *pattern = [NSDateFormatter dateFormatFromTemplate:@"j" options:0 locale:NSLocale.autoupdatingCurrentLocale];
  if (!pattern.length) return nil;
  return @([pattern containsString:@"H"] || [pattern containsString:@"k"]);
}

- (NSArray<NSString *> *)supportedEvents {
  return @[@"PepperCommand", @"PepperOpenURL", @"PepperWindowKey", @"PepperDesktopActivity", @"PepperWindowVisible", @"PepperTitleBarHeight", @"PepperPathAvailable",
           @"PepperPhotoPaste", @"PepperPhotoGallery", @"PepperViewerCall", @"PepperTimestampSwipe", @"PepperAlbumStep"];
}

RCT_EXPORT_METHOD(observeActivity:(BOOL)enabled) {
  [activity observe:enabled ? self : nil];
}

- (void)networkAvailable:(NSNotification *)note {
  if (!_network) return;
  pepper_iroh_network_change();
  [NSNotificationCenter.defaultCenter postNotificationName:@"PepperPathAvailable" object:nil];
  [self sendEventWithName:@"PepperPathAvailable" body:nil];
}

RCT_EXPORT_METHOD(observeNetwork:(BOOL)enabled) {
  NSNotificationCenter *workspace = NSWorkspace.sharedWorkspace.notificationCenter;
  [workspace removeObserver:self name:NSWorkspaceDidWakeNotification object:nil];
  if (_network) nw_path_monitor_cancel(_network);
  _network = nil;
  if (!enabled) return;
  [workspace addObserver:self selector:@selector(networkAvailable:) name:NSWorkspaceDidWakeNotification object:nil];
  _network = nw_path_monitor_create();
  nw_path_monitor_set_queue(_network, dispatch_get_main_queue());
  __weak MacWindow *owner = self;
  __weak nw_path_monitor_t monitor = _network;
  __block BOOL initial = YES;
  nw_path_monitor_set_update_handler(_network, ^(nw_path_t path) {
    MacWindow *window = owner;
    if (!window || !monitor || monitor != window->_network) return;
    // Initial sync already runs at mount. A usable path is a hint to
    // retry, never proof that the user's node accepted a message.
    if (!initial && nw_path_get_status(path) == nw_path_status_satisfied) {
      [window networkAvailable:nil];
    }
    initial = NO;
  });
  nw_path_monitor_start(_network);
}

- (void)dealloc {
  if (_network) nw_path_monitor_cancel(_network);
}

+ (BOOL)canReadTranscript {
  return activity.canReadTranscript;
}

- (NSDictionary *)constantsToExport {
  return @{ @"isKey": @(MacWindow.canReadTranscript), @"titleBarHeight": @(conversation.contentView.safeAreaInsets.top) };
}

+ (void)titleBarChanged:(NSNotification *)note {
  [current sendEventWithName:@"PepperTitleBarHeight" body:@(conversation.contentView.safeAreaInsets.top)];
}

+ (void)focusChanged {
  BOOL focused = self.canReadTranscript;
  windowTitle.textColor = conversation.isKeyWindow ? NSColor.secondaryLabelColor : NSColor.tertiaryLabelColor;
  if (!focused) [current finishBack:NO];
  [current sendEventWithName:@"PepperWindowKey" body:@(focused)];
}

RCT_EXPORT_METHOD(setBackGestureEnabled:(BOOL)enabled paneWidth:(double)width compactTransition:(BOOL)shortSlide) {
  [self finishBack:NO];
  _paneWidth = enabled && isfinite(width) ? MAX(0, width) : 0;
  _shortSlide = shortSlide;
}

- (void)finishBack:(BOOL)commit {
  if (_showingTimes) {
    [self sendEventWithName:@"PepperTimestampSwipe" body:@{@"id": _transcript, @"ended": @YES}];
  }
  _showingTimes = NO;
  [_deck endAlbumDrag:NO];
  _deck = nil;
  _pagingAlbum = NO;
  _transcript = nil;
  _tracking = NO;
  _distance = 0;
  [_cue finish:commit compactTransition:_shortSlide];
  _cue = nil;
  if (commit) [MacWindow command:@"back"];
}

- (BOOL)handleBackEvent:(NSEvent *)event {
  if (_paneWidth <= 0 || !conversation.isKeyWindow || event.window != conversation) return NO;
  NSResponder *responder = conversation.firstResponder;
  BOOL composing = [responder conformsToProtocol:@protocol(NSTextInputClient)] &&
                   [(id<NSTextInputClient>)responder hasMarkedText];
  if (event.type == NSEventTypeOtherMouseDown) {
    if (event.buttonNumber != 3 || composing) return NO;
    [self finishBack:YES];
    return YES;
  }
  if (event.momentumPhase != NSEventPhaseNone) return NO;
  NSView *root = conversation.contentView;
  CGFloat edge = MAX(0, NSWidth(root.bounds) - _paneWidth);
  if (event.phase == NSEventPhaseBegan) {
    [self finishBack:NO];
    _tracking = event.hasPreciseScrollingDeltas &&
                NSPointInRect(event.locationInWindow, conversation.contentLayoutRect) &&
                event.locationInWindow.x >= edge && !NSEvent.pressedMouseButtons;
    if (_tracking) {
      // Bind the gesture to the pane under the pointer at touch-down. A
      // horizontal composer strip owns both directions, including at its ends.
      NSPoint point = [root.superview convertPoint:event.locationInWindow fromView:nil];
      for (NSView *view = [root hitTest:point]; view; view = view.superview) {
        NSString *identifier = view.accessibilityIdentifier;
        if ([identifier isEqualToString:@"draft-photos"] || [identifier isEqualToString:@"emoji-suggestions"]) {
          _tracking = NO;
          break;
        }
        if ([identifier hasPrefix:@"transcript:"] || [identifier hasPrefix:@"photo-stack:"]) {
          if ([identifier hasPrefix:@"photo-stack:"]) _deck = findDeck(view);
          _transcript = identifier;
          break;
        }
      }
    }
  }
  if (!_tracking) return NO;
  if (composing || event.modifierFlags & (NSEventModifierFlagDeviceIndependentFlagsMask & ~NSEventModifierFlagCapsLock)) {
    [self finishBack:NO];
    return NO;
  }
  // Lock to the first deliberate axis. Once a vertical scroll has begun,
  // sideways drift can never navigate away from the transcript.
  if (!_cue && !_showingTimes && !_pagingAlbum && (event.scrollingDeltaX != 0 || event.scrollingDeltaY != 0)) {
    if (fabs(event.scrollingDeltaX) <= 1.4 * fabs(event.scrollingDeltaY)) {
      [self finishBack:NO];
      return NO;
    }
    if ([_transcript hasPrefix:@"photo-stack:"]) {
      _pagingAlbum = YES;
    } else if (event.scrollingDeltaX < 0 && _transcript) {
      _showingTimes = YES;
    } else if (event.scrollingDeltaX > 0 && NSEvent.isSwipeTrackingFromScrollEventsEnabled) {
      _cue = [[BackCue alloc] initWithFrame:NSMakeRect(edge, NSMidY(root.bounds) - 42, 42, 84)];
      [root addSubview:_cue positioned:NSWindowAbove relativeTo:nil];
    } else {
      [self finishBack:NO];
      return NO;
    }
  }
  if (_pagingAlbum) {
    // A gesture belongs to exactly one card, even at the ends of the stack.
    _distance -= event.scrollingDeltaX;
    [_deck dragAlbum:_distance];
    if (event.phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) {
      if (event.phase == NSEventPhaseEnded && fabs(_distance) >= 32) {
        [_deck endAlbumDrag:YES];
        _deck = nil;
        [self sendEventWithName:@"PepperAlbumStep" body:@{@"id": _transcript, @"step": @(_distance > 0 ? 1 : -1)}];
      }
      [self finishBack:NO];
    }
    return YES;
  }
  if (_showingTimes) {
    if (event.phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) {
      [self finishBack:NO];
    } else if (event.scrollingDeltaX != 0) {
      [self sendEventWithName:@"PepperTimestampSwipe" body:@{@"id": _transcript, @"delta": @(-event.scrollingDeltaX)}];
    }
    return YES;
  }
  const CGFloat threshold = 50;
  _distance = MIN(threshold * 1.1, MAX(0, _distance + event.scrollingDeltaX));
  [_cue reveal:MIN(1, _distance / threshold)];
  BOOL consumed = _cue != nil;
  if (event.phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) {
    [self finishBack:event.phase == NSEventPhaseEnded && _distance >= threshold];
  }
  return consumed;
}

+ (void)trackWindow:(NSWindow *)window {
  if (conversation == window) return;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel | NSEventMaskOtherMouseDown
                                         handler:^NSEvent *(NSEvent *event) {
      return [current handleBackEvent:event] ? nil : event;
    }];
  });
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [center removeObserver:self];
  conversation = window;
  NSTitlebarAccessoryViewController *title = [NSTitlebarAccessoryViewController new];
  title.layoutAttribute = NSLayoutAttributeLeft;
  title.view = [PepperWindowTitle new];
  NSTextField *label = [NSTextField labelWithString:window.title];
  label.font = [NSFont systemFontOfSize:NSFont.systemFontSize weight:NSFontWeightSemibold];
  [label setAccessibilityElement:NO]; // NSWindow already announces its title.
  label.translatesAutoresizingMaskIntoConstraints = NO;
  [title.view addSubview:label];
  PepperRouteDot *route = [PepperRouteDot new];
  route.hidden = YES;
  route.translatesAutoresizingMaskIntoConstraints = NO;
  [title.view addSubview:route];
  windowRoute = route;
  [NSLayoutConstraint activateConstraints:@[
    [title.view.heightAnchor constraintEqualToConstant:window.frame.size.height - NSMaxY(window.contentLayoutRect)],
    [label.leadingAnchor constraintEqualToAnchor:title.view.leadingAnchor],
    [route.leadingAnchor constraintEqualToAnchor:label.trailingAnchor constant:5],
    [route.trailingAnchor constraintEqualToAnchor:title.view.trailingAnchor],
    [route.widthAnchor constraintEqualToConstant:11],
    [route.heightAnchor constraintEqualToConstant:11],
    [route.centerYAnchor constraintEqualToAnchor:title.view.centerYAnchor],
    [label.centerYAnchor constraintEqualToAnchor:title.view.centerYAnchor]
  ]];
  windowTitle = label;
  [window addTitlebarAccessoryViewController:title];
  title.view.translatesAutoresizingMaskIntoConstraints = NO;
  activity = [[DesktopActivity alloc] initWithWindow:window];
  [center addObserver:self selector:@selector(fitUnreadCount:) name:NSWindowDidResizeNotification object:window];
  for (NSString *name in @[NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification,
                           NSWindowDidChangeScreenNotification]) {
    [center addObserver:self selector:@selector(titleBarChanged:) name:name object:window];
  }
  [self focusChanged];
}

+ (void)command:(NSString *)name {
  [current sendEventWithName:@"PepperCommand" body:name];
}

+ (void)photoPaste:(NSDictionary<NSString *,id> *)event {
  [current sendEventWithName:@"PepperPhotoPaste" body:event];
}

+ (void)fitUnreadCount:(NSNotification *)note {
  // Reserve room for the widest updater pill and route dot. NSWindow
  // keeps the exact count for accessibility and the Window menu.
  BOOL narrow = !windowRoute.hidden && conversation.frame.size.width < 340;
  NSString *title = narrow && windowUnread > 99 ? @"Pepper (99+)"
    : windowUnread > 9999 ? @"Pepper (9999+)" : conversation.title;
  if (![windowTitle.stringValue isEqualToString:title]) windowTitle.stringValue = title;
}

RCT_EXPORT_METHOD(setUnreadCount:(NSInteger)count) {
  windowUnread = count;
  conversation.title = count > 0 ? [NSString stringWithFormat:@"Pepper (%ld)", (long)count] : @"Pepper";
  [MacWindow fitUnreadCount:nil];
}

+ (NSView *)makeViewerRoute {
  PepperRouteDot *dot = [[PepperRouteDot alloc] initWithFrame:NSMakeRect(0, 0, 11, 11)];
  viewerRoute = dot;
  dot.image = windowRoute.image;
  dot.hidden = !dot.image;
  [dot setAccessibilityLabel:windowRoute.accessibilityLabel];
  return dot;
}

RCT_EXPORT_METHOD(setNodeRoute:(NSString *)label color:(NSColor *)color ring:(BOOL)ring) {
  NSImage *image = nil;
  if (label.length && color) {
    image = [NSImage imageWithSize:NSMakeSize(11, 11) flipped:NO drawingHandler:^BOOL(NSRect rect) {
      [[NSColor colorWithWhite:0 alpha:0.4] setFill];
      [[NSBezierPath bezierPathWithOvalInRect:rect] fill];
      [color setFill];
      [[NSBezierPath bezierPathWithOvalInRect:NSInsetRect(rect, 1, 1)] fill];
      if (ring) {
        [[NSColor colorWithWhite:0.09 alpha:1] setFill];
        [[NSBezierPath bezierPathWithOvalInRect:NSInsetRect(rect, 3, 3)] fill];
      }
      return YES;
    }];
  }
  windowRoute.image = image;
  windowRoute.hidden = !image;
  [MacWindow fitUnreadCount:nil];
  [windowRoute setAccessibilityLabel:label];
  viewerRoute.image = image;
  viewerRoute.hidden = !image;
  [viewerRoute setAccessibilityLabel:label];
}

RCT_EXPORT_METHOD(setNodeUpdate:(NSString *)title ordering:(BOOL)ordering error:(NSString *)error) {
  [(id<MacPhotoPicking>)conversation.delegate setNodeUpdate:title ordering:ordering error:error];
}

RCT_EXPORT_METHOD(finishNodeUpdate:(NSString *)token) {
  [(id<MacPhotoPicking>)conversation.delegate finishNodeUpdate:token];
}

RCT_EXPORT_METHOD(setCanvasColor:(NSColor *)color) {
  if (color) conversation.backgroundColor = color;
}

RCT_EXPORT_METHOD(setSettingsAvailable:(BOOL)available) {
  [(id<MacPhotoPicking>)conversation.delegate setSettingsAvailable:available];
}

RCT_EXPORT_METHOD(finishQuickSwitch:(BOOL)ready) {
  [(id<MacPhotoPicking>)conversation.delegate finishQuickSwitch:ready];
}

RCT_EXPORT_METHOD(setUpdateBlocked:(BOOL)blocked) {
  [(id<MacPhotoPicking>)conversation.delegate setUpdateBlocked:blocked];
}

RCT_EXPORT_METHOD(pickPhotos:(NSString *)composer) {
  [(id<MacPhotoPicking>)conversation.delegate pickPhotos:composer];
}

RCT_EXPORT_METHOD(preparePhotoEditor) {
  [(id<MacPhotoPicking>)conversation.delegate preparePhotoEditor];
}

// The full-screen AppKit viewer covers the React call UI. Mirror only its
// current controls, including when opening a viewer mid-call.
- (void)refreshViewerCall {
  __weak MacWindow *owner = self;
  [(id<MacPhotoPicking>)conversation.delegate viewerCall:_viewerCall ?: @{}
    action:^(NSString *callID, NSString *action) {
      MacWindow *window = owner;
      if (!window || window != current || ![window->_viewerCall[@"id"] isEqual:callID]) return;
      [window sendEventWithName:@"PepperViewerCall" body:@{@"id": callID, @"action": action}];
    }];
}

RCT_EXPORT_METHOD(setViewerCall:(NSDictionary *)call) {
  if (current && current != self) return;
  _viewerCall = [call[@"id"] isKindOfClass:NSString.class] && [call[@"id"] length] ? [call copy] : nil;
  [self refreshViewerCall];
}

RCT_EXPORT_METHOD(dismissCallPrivacy) {
  NSWindow *sheet = _callPrivacy.window;
  _callPrivacy = nil;
  [sheet.sheetParent endSheet:sheet returnCode:NSModalResponseCancel];
}

RCT_EXPORT_METHOD(showCallPrivacy:(NSString *)title message:(NSString *)message result:(RCTResponseSenderBlock)result) {
  [self dismissCallPrivacy];
  // A sheet attached to the conversation would be hidden under the photo panel.
  NSWindow *host = conversation;
  for (NSWindow *child in conversation.childWindows) {
    if ([child.identifier isEqualToString:@"photo-viewer"] && child.isVisible) host = child;
  }
  if (!host || host.attachedSheet || current != self) {
    result(@[@NO]);
    return;
  }
  NSAlert *alert = [NSAlert new];
  _callPrivacy = alert;
  alert.messageText = title;
  alert.informativeText = message;
  NSButton *proceed = [alert addButtonWithTitle:@"Continue"];
  [alert addButtonWithTitle:@"Cancel"];
  // A Return key held through the preceding action must not grant consent.
  proceed.keyEquivalent = @"";
  __weak NSAlert *request = alert;
  __weak MacWindow *owner = self;
  id monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskOtherMouseDown | NSEventMaskKeyDown
    handler:^NSEvent *(NSEvent *event) {
      NSWindow *sheet = request.window;
      if (!sheet || sheet.sheetParent != host) return event;
      BOOL outside = event.window == host && event.type == NSEventTypeLeftMouseDown;
      BOOL back = event.type == NSEventTypeOtherMouseDown && event.buttonNumber == 3;
      BOOL cancel = event.type == NSEventTypeKeyDown && (event.keyCode == 53 ||
        ((event.modifierFlags & NSEventModifierFlagCommand) && [event.charactersIgnoringModifiers isEqualToString:@"["]));
      if (outside || ((event.window == sheet || event.window == host) && (back || cancel))) {
        [host endSheet:sheet returnCode:NSModalResponseCancel];
        return nil;
      }
      return event;
    }];
  [alert beginSheetModalForWindow:host completionHandler:^(NSModalResponse response) {
    [NSEvent removeMonitor:monitor];
    MacWindow *window = owner;
    BOOL active = window && window->_callPrivacy && window->_callPrivacy == request;
    if (active) window->_callPrivacy = nil;
    result(@[@(active && response == NSAlertFirstButtonReturn)]);
  }];
}

- (void)invalidate {
  [super invalidate];
  dispatch_async(dispatch_get_main_queue(), ^{
    [self dismissCallPrivacy];
    self->_viewerCall = nil;
    if (current == self) [self refreshViewerCall];
  });
}

+ (void)photoGallery:(NSDictionary<NSString *,id> *)event {
  if (event[@"open"]) [current refreshViewerCall];
  [current sendEventWithName:@"PepperPhotoGallery" body:event];
}

RCT_EXPORT_METHOD(clearClipPosters:(NSString *)account) {
  [(id<MacPhotoPicking>)NSApp.delegate clearClipPosters:account];
}

RCT_EXPORT_METHOD(showPhoto:(NSString *)gallery key:(NSString *)key) {
  [(id<MacPhotoPicking>)conversation.delegate showPhoto:gallery key:key];
}

RCT_EXPORT_METHOD(showQuotedPhoto:(NSString *)gallery key:(NSString *)key) {
  [(id<MacPhotoPicking>)conversation.delegate showQuotedPhoto:gallery key:key];
}

RCT_EXPORT_METHOD(dismissPhoto:(NSString *)gallery) {
  [(id<MacPhotoPicking>)conversation.delegate dismissPhoto:gallery];
}

RCT_EXPORT_METHOD(galleryWindow:(NSString *)viewer keys:(NSArray<NSString *> *)keys) {
  [(id<MacPhotoPicking>)conversation.delegate galleryWindow:viewer keys:keys];
}

RCT_EXPORT_METHOD(galleryWindowWithReply:(NSString *)viewer keys:(NSArray<NSString *> *)keys canReply:(BOOL)canReply) {
  [(id<MacPhotoPicking>)conversation.delegate galleryWindowWithReply:viewer keys:keys canReply:canReply];
}

RCT_EXPORT_METHOD(galleryWindowWithActions:(NSString *)viewer keys:(NSArray<NSString *> *)keys canReply:(BOOL)canReply canShow:(BOOL)canShow) {
  [(id<MacPhotoPicking>)conversation.delegate galleryWindowWithActions:viewer keys:keys canReply:canReply canShow:canShow];
}

RCT_EXPORT_METHOD(galleryProgress:(NSString *)viewer key:(NSString *)key label:(NSString *)label fraction:(double)fraction) {
  [(id<MacPhotoPicking>)conversation.delegate galleryProgress:viewer key:key label:label fraction:fraction];
}

RCT_EXPORT_METHOD(galleryImage:(NSString *)viewer key:(NSString *)key uri:(NSString *)uri
                  kind:(NSString *)kind width:(double)width height:(double)height hdrSize:(NSInteger)hdrSize) {
  [(id<MacPhotoPicking>)conversation.delegate galleryImage:viewer key:key uri:uri kind:kind width:width height:height hdrSize:hdrSize];
}

RCT_EXPORT_METHOD(galleryMotion:(NSString *)viewer key:(NSString *)key still:(NSString *)still motion:(NSString *)motion) {
  [(id<MacPhotoPicking>)conversation.delegate galleryMotion:viewer key:key still:still motion:motion];
}

+ (void)openLink:(NSURL *)URL {
  if (!current) {
    if (!pendingURLs) pendingURLs = [NSMutableArray array];
    if (pendingURLs.count < 8) [pendingURLs addObject:URL];
    return;
  }
  [current sendEventWithName:@"PepperOpenURL" body:URL.absoluteString];
}

// Wait for JS listeners before delivering a link that launched the app.
RCT_EXPORT_METHOD(ready) {
  current = self;
  [self refreshViewerCall];
  [MacWindow focusChanged];
  [MacWindow titleBarChanged:nil];
  for (NSURL *url in pendingURLs) [MacWindow openLink:url];
  pendingURLs = nil;
}

RCT_EXPORT_METHOD(symbol:(NSString *)name pointSize:(double)size color:(NSColor *)color
                  resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSImage *symbol = [NSImage imageWithSystemSymbolName:name accessibilityDescription:nil];
  NSImageSymbolConfiguration *config =
    [NSImageSymbolConfiguration configurationWithPointSize:size * 2 weight:NSFontWeightMedium];
  // Render the tint into the PNG. Template tinting fills the entire icon
  // rectangle when AppKit snapshots a chat row for its pin animation.
  if ([name isEqualToString:@"livephoto"] && color) {
    config = [config configurationByApplyingConfiguration:
      [NSImageSymbolConfiguration configurationWithHierarchicalColor:color]];
    config = [config configurationByApplyingConfiguration:
      [NSImageSymbolConfiguration configurationWithScale:NSImageSymbolScaleLarge]];
  } else if (color) {
    config = [config configurationByApplyingConfiguration:
      [NSImageSymbolConfiguration configurationWithPaletteColors:@[color]]];
    // Preserve cutouts in layered symbols such as checkmark.circle.fill.
    config = [config configurationByApplyingConfiguration:NSImageSymbolConfiguration.configurationPreferringMonochrome];
  }
  NSData *data = [symbol imageWithSymbolConfiguration:config].TIFFRepresentation;
  if (!data) {
    resolve(nil);
    return;
  }
  NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithData:data];
  NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
  resolve([@"data:image/png;base64," stringByAppendingString:[png base64EncodedStringWithOptions:0]]);
}
@end
