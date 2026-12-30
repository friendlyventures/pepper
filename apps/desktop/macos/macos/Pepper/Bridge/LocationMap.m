#import <MapKit/MapKit.h>
#import <React/RCTViewManager.h>

// The transcript owns one still image per mounted card, never a running map.
// Let MapKit manage its tile cache; don't keep a separate location history.
@interface PepperLocationPreview : NSImageView
@property(nonatomic, copy) NSDictionary *scene;
@property(nonatomic) BOOL active;
@end

@implementation PepperLocationPreview {
    MKMapSnapshotter *_request;
    NSSize _size;
}

- (NSView *)hitTest:(NSPoint)point { return nil; }

- (void)cancel {
    [NSNotificationCenter.defaultCenter removeObserver:self name:NSViewBoundsDidChangeNotification object:nil];
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(load) object:nil];
    [_request cancel];
    _request = nil;
}

- (void)setScene:(NSDictionary *)scene {
    if ([_scene isEqual:scene]) return;
    _scene = [scene copy];
    [self cancel];
    self.image = nil;
    self.needsLayout = YES;
}

- (void)setActive:(BOOL)active {
    _active = active;
    if (!active) [self cancel];
    self.needsLayout = YES;
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center removeObserver:self name:@"PepperPathAvailable" object:nil];
    [center removeObserver:self name:NSWindowDidBecomeKeyNotification object:nil];
    if (self.window) {
        [center addObserver:self selector:@selector(retry:) name:@"PepperPathAvailable" object:nil];
        [center addObserver:self selector:@selector(retry:) name:NSWindowDidBecomeKeyNotification object:self.window];
    } else {
        [self cancel];
    }
    self.needsLayout = YES;
}

- (void)retry:(NSNotification *)note {
    if (!_active || self.image) return;
    [self cancel];
    self.needsLayout = YES;
}

- (void)layout {
    [super layout];
    if (!NSEqualSizes(self.bounds.size, _size)) {
        [self cancel];
        _size = self.bounds.size;
        self.image = nil;
    }
    if (!_active || !self.window || self.image || _request || NSIsEmptyRect(self.bounds)) return;
    // Skip intermediate sizes and cards passing through a fast scroll.
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(load) object:nil];
    [self performSelector:@selector(load) withObject:nil afterDelay:0.16];
}

- (void)load {
    if (!_active || !self.window.isKeyWindow) return;
    // The row can become visible before the map itself (e.g. only the
    // caption is on screen). Wait for its next scroll, without polling.
    if (NSHeight(NSIntersectionRect(self.visibleRect, self.bounds)) < NSHeight(self.bounds) * 0.25) {
        NSClipView *clip = self.enclosingScrollView.contentView;
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        [center removeObserver:self name:NSViewBoundsDidChangeNotification object:nil];
        if (clip) [center addObserver:self selector:@selector(retry:) name:NSViewBoundsDidChangeNotification object:clip];
        return;
    }
    NSNumber *lat = _scene[@"latitude"], *lon = _scene[@"longitude"];
    if (![lat isKindOfClass:NSNumber.class] || ![lon isKindOfClass:NSNumber.class]) return;
    CLLocationCoordinate2D point = CLLocationCoordinate2DMake(lat.doubleValue, lon.doubleValue);
    // A Mercator map would clamp polar coordinates to a different location.
    if (!CLLocationCoordinate2DIsValid(point) || fabs(point.latitude) >= 85) return;
    MKMapSnapshotOptions *options = [MKMapSnapshotOptions new];
    options.region = MKCoordinateRegionMake(point, MKCoordinateSpanMake(0.003, 0.003));
    options.size = _size;
    options.appearance = [NSAppearance appearanceNamed:[_scene[@"dark"] boolValue] ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    MKStandardMapConfiguration *style = [[MKStandardMapConfiguration alloc] init];
    style.pointOfInterestFilter = MKPointOfInterestFilter.filterExcludingAllCategories;
    options.preferredConfiguration = style;
    _request = [[MKMapSnapshotter alloc] initWithOptions:options];
    __weak typeof(self) weakSelf = self;
    __weak MKMapSnapshotter *request = _request;
    [_request startWithCompletionHandler:^(MKMapSnapshot *snapshot, NSError *error) {
        typeof(self) view = weakSelf;
        if (!view || !request || view->_request != request) return;
        view->_request = nil;
        if (snapshot) view.image = snapshot.image;
    }];
}
@end

@interface PepperLocationPreviewManager : RCTViewManager
@end

@implementation PepperLocationPreviewManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(scene, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(active, BOOL)
- (NSView *)view { return [PepperLocationPreview new]; }
@end

// A detached map remains an ordinary Pepper document window. Escape belongs
// here rather than to the chat's event monitor or an AppKit field editor.
@interface PepperMapWindow : NSWindow
@end

@implementation PepperMapWindow
- (void)sendEvent:(NSEvent *)event {
    if (event.type == NSEventTypeKeyDown && event.keyCode == 53 &&
        !(event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                 NSEventModifierFlagOption | NSEventModifierFlagShift))) {
        if (!event.isARepeat) [self performClose:nil];
        return;
    }
    [super sendEvent:event];
}
@end

// Only mounted when a shared location is opened. Tracking the sender's pin
// never requires the Mac's location or a user tracking control.
@interface PepperLocationMap : NSView <MKMapViewDelegate, NSWindowDelegate>
@property(nonatomic, copy) RCTDirectEventBlock onMapWindow;
@property(nonatomic, copy) NSDictionary *scene;
@property(nonatomic, copy) NSColor *pinColor;
@property(nonatomic) BOOL darkMap;
@end

@implementation PepperLocationMap {
    MKMapView *_map;
    MKPointAnnotation *_pin;
    NSInteger _revision;
    PepperMapWindow *_detached;
    NSTextField *_heading, *_detail, *_coordinates, *_error;
    NSInteger _focus;
    BOOL _opened;
}

- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        _map = [[MKMapView alloc] initWithFrame:self.bounds];
        _map.delegate = self;
        _map.showsUserTrackingButton = NO;
        _map.showsUserLocation = NO;
        _map.showsZoomControls = YES;
        _map.pitchEnabled = NO;
        _map.showsPitchControl = NO;
        _map.rotateEnabled = NO;
        [self addSubview:_map];
    }
    return self;
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (!self.window) {
        // Message deletion, sign-out and host teardown all unmount this view.
        [self dismissMap:nil];
    }
}

- (void)dismissMap:(NSNotification *)note {
    [_detached close];
}

- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object != _detached) return;
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
    [NSDistributedNotificationCenter.defaultCenter removeObserver:self];
    _detached.delegate = nil;
    _detached = nil;
    _heading = _detail = _coordinates = _error = nil;
    if (self.window && self.onMapWindow) self.onMapWindow(@{@"action": @"close"});
}

- (void)centerPin:(id)sender {
    if (_pin) [_map setCenterCoordinate:_pin.coordinate animated:!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion];
}

- (void)openMaps:(id)sender {
    if (self.onMapWindow) self.onMapWindow(@{@"action": @"maps"});
}

- (NSTextField *)label:(NSFont *)font {
    NSTextField *field = [NSTextField labelWithString:@""];
    field.font = font;
    field.textColor = NSColor.secondaryLabelColor;
    field.lineBreakMode = NSLineBreakByTruncatingTail;
    [field setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
    return field;
}

// Move the existing MKMapView, not a snapshot or a new camera centered
// on the pin. The original React host continues delivering live fixes.
- (void)openWindow:(NSDictionary *)dimensions {
    // Camera distance alone changes zoom on resize. Keep the center and
    // map points per screen point, but leave an unready map in its sheet.
    MKMapRect visible = _map.visibleMapRect;
    CGFloat viewport = NSWidth(_map.bounds);
    if (!isfinite(viewport) || viewport <= 0 || MKMapRectIsEmpty(visible) ||
        !isfinite(MKMapRectGetMidX(visible)) || !isfinite(MKMapRectGetMidY(visible))) return;
    double scale = visible.size.width / viewport;
    if (!isfinite(scale) || scale <= 0) return;
    NSSize size = NSMakeSize([dimensions[@"width"] doubleValue], [dimensions[@"height"] doubleValue]);
    NSSize minimum = NSMakeSize([dimensions[@"minWidth"] doubleValue], [dimensions[@"minHeight"] doubleValue]);
    PepperMapWindow *window = [[PepperMapWindow alloc] initWithContentRect:(NSRect){NSZeroPoint, size}
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    if (!window) return;
    window.title = @"Location";
    window.tabbingMode = NSWindowTabbingModeDisallowed;
    window.restorable = NO;
    window.releasedWhenClosed = NO;
    window.contentMinSize = minimum;
    window.delegate = self;
    _detached = window;

    _heading = [self label:[NSFont systemFontOfSize:14 weight:NSFontWeightSemibold]];
    _heading.textColor = NSColor.labelColor;
    NSFont *font = [NSFont systemFontOfSize:12];
    _detail = [self label:font];
    _coordinates = [self label:font];
    _coordinates.selectable = YES;
    _error = [self label:font];
    _error.textColor = NSColor.systemRedColor;
    NSStackView *info = [NSStackView stackViewWithViews:@[_heading, _detail, _coordinates, _error]];
    info.orientation = NSUserInterfaceLayoutOrientationVertical;
    info.alignment = NSLayoutAttributeLeading;
    info.spacing = 2;
    NSButton *center = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"scope" accessibilityDescription:@"Center on pin"]
                                           target:self action:@selector(centerPin:)];
    center.toolTip = @"Center on pin";
    center.bezelStyle = NSBezelStyleCircular;
    NSButton *open = [NSButton buttonWithTitle:@"Open in Maps" target:self action:@selector(openMaps:)];
    open.controlSize = NSControlSizeLarge;
    open.bezelColor = self.pinColor;

    NSView *root = window.contentView;
    [_map removeFromSuperview];
    for (NSView *view in @[_map, info, center, open]) {
        view.translatesAutoresizingMaskIntoConstraints = NO;
        [root addSubview:view];
    }
    [NSLayoutConstraint activateConstraints:@[
        [_map.topAnchor constraintEqualToAnchor:root.topAnchor],
        [_map.leadingAnchor constraintEqualToAnchor:root.leadingAnchor],
        [_map.trailingAnchor constraintEqualToAnchor:root.trailingAnchor],
        [info.topAnchor constraintEqualToAnchor:_map.bottomAnchor constant:12],
        [info.leadingAnchor constraintEqualToAnchor:root.leadingAnchor constant:16],
        [info.trailingAnchor constraintEqualToAnchor:center.leadingAnchor constant:-12],
        [center.centerYAnchor constraintEqualToAnchor:info.centerYAnchor],
        [center.trailingAnchor constraintEqualToAnchor:root.trailingAnchor constant:-16],
        [open.topAnchor constraintEqualToAnchor:info.bottomAnchor constant:10],
        [open.leadingAnchor constraintEqualToAnchor:info.leadingAnchor],
        [open.trailingAnchor constraintEqualToAnchor:center.trailingAnchor],
        [open.bottomAnchor constraintEqualToAnchor:root.bottomAnchor constant:-12],
    ]];
    [root layoutSubtreeIfNeeded];
    double width = scale * NSWidth(_map.bounds), height = scale * NSHeight(_map.bounds);
    MKMapRect expanded = MKMapRectMake(MKMapRectGetMidX(visible) - width / 2,
        MKMapRectGetMidY(visible) - height / 2, width, height);
    [_map setVisibleMapRect:expanded animated:NO];
    [window center];
    NSNotificationCenter *workspace = NSWorkspace.sharedWorkspace.notificationCenter;
    for (NSString *name in @[NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceScreensDidSleepNotification, NSWorkspaceWillSleepNotification]) {
        [workspace addObserver:self selector:@selector(dismissMap:) name:name object:nil];
    }
    [NSDistributedNotificationCenter.defaultCenter addObserver:self selector:@selector(dismissMap:)
        name:@"com.apple.screenIsLocked" object:nil suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
}

- (void)updateWindow {
    NSDictionary *options = _scene[@"window"];
    if (![options isKindOfClass:NSDictionary.class] || !self.onMapWindow || !self.window) return;
    NSInteger focus = [options[@"focus"] integerValue];
    BOOL opening = !_opened;
    if (opening) {
        [self openWindow:options[@"size"]];
        if (!_detached) {
            self.onMapWindow(@{@"action": @"failed"});
            return;
        }
        _opened = YES;
    }
    if (!_detached) return;
    _detached.appearance = _map.appearance;
    _heading.stringValue = options[@"heading"];
    _heading.toolTip = _heading.stringValue;
    _detail.stringValue = options[@"detail"];
    _detail.hidden = !_detail.stringValue.length;
    _detail.toolTip = _detail.stringValue;
    _coordinates.stringValue = options[@"coordinates"];
    _error.stringValue = options[@"error"];
    _error.hidden = !_error.stringValue.length;
    if (opening || _focus != focus) {
        _focus = focus;
        if (_detached.miniaturized) [_detached deminiaturize:nil];
        [_detached makeKeyAndOrderFront:nil];
    }
    if (opening) self.onMapWindow(@{@"action": @"opened"});
}

- (void)setDarkMap:(BOOL)darkMap {
    _darkMap = darkMap;
    _map.appearance = [NSAppearance appearanceNamed:darkMap ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
}

- (void)setPinColor:(NSColor *)color {
    _pinColor = [color copy];
    if (_pin) ((MKMarkerAnnotationView *)[_map viewForAnnotation:_pin]).markerTintColor = _pinColor;
}

- (MKAnnotationView *)mapView:(MKMapView *)mapView viewForAnnotation:(id<MKAnnotation>)annotation {
    if (annotation != _pin) return nil;
    MKMarkerAnnotationView *marker = [[MKMarkerAnnotationView alloc] initWithAnnotation:annotation reuseIdentifier:nil];
    marker.markerTintColor = _pinColor;
    marker.displayPriority = MKFeatureDisplayPriorityRequired;
    marker.accessibilityLabel = @"Shared location";
    return marker;
}

- (void)setScene:(NSDictionary *)scene {
    _scene = [scene copy];
    self.needsLayout = YES;
}

- (void)layout {
    [super layout];
    if (NSIsEmptyRect(self.bounds)) return;
    if (!_opened && !NSEqualRects(_map.frame, self.bounds)) _map.frame = self.bounds;
    NSNumber *lat = _scene[@"latitude"], *lon = _scene[@"longitude"];
    if (![lat isKindOfClass:NSNumber.class] || ![lon isKindOfClass:NSNumber.class]) return;
    CLLocationCoordinate2D point = CLLocationCoordinate2DMake(lat.doubleValue, lon.doubleValue);
    if (!CLLocationCoordinate2DIsValid(point)) return;

    NSInteger revision = [_scene[@"revision"] integerValue];
    BOOL recenter = revision != _revision;
    _revision = revision;
    if (!_pin) {
        _pin = [MKPointAnnotation new];
        _pin.coordinate = point;
        [_map setRegion:MKCoordinateRegionMake(point, MKCoordinateSpanMake(0.008, 0.008)) animated:NO];
        [_map addAnnotation:_pin];
        [self updateWindow];
        return;
    }

    [self updateWindow];
    // Keep the chosen zoom. While exploring, move only the live marker
    // until the user explicitly recenters or pans back to the pin.
    if (!recenter && point.latitude == _pin.coordinate.latitude && point.longitude == _pin.coordinate.longitude) return;
    CGPoint old = [_map convertCoordinate:_pin.coordinate toPointToView:_map];
    BOOL following = hypot(old.x - NSMidX(_map.bounds), old.y - NSMidY(_map.bounds)) < 3;
    _pin.coordinate = point;
    if (recenter || following) {
        [_map setCenterCoordinate:point animated:!NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion];
    }
}
@end

@interface PepperLocationMapManager : RCTViewManager
@end

@implementation PepperLocationMapManager
RCT_EXPORT_MODULE()
RCT_EXPORT_VIEW_PROPERTY(scene, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(pinColor, UIColor)
RCT_EXPORT_VIEW_PROPERTY(darkMap, BOOL)
RCT_EXPORT_VIEW_PROPERTY(onMapWindow, RCTDirectEventBlock)

- (NSView *)view { return [PepperLocationMap new]; }
@end
