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
    options.region = MKCoordinateRegionMake(point, MKCoordinateSpanMake(0.008, 0.008));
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

// Only mounted when a shared location is opened. Tracking the sender's pin
// never requires the Mac's location or a user tracking control.
@interface PepperLocationMap : NSView <MKMapViewDelegate>
@property(nonatomic, copy) NSDictionary *scene;
@property(nonatomic, copy) NSColor *pinColor;
@property(nonatomic) BOOL darkMap;
@end

@implementation PepperLocationMap {
    MKMapView *_map;
    MKPointAnnotation *_pin;
    NSInteger _revision;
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
    if (!NSEqualRects(_map.frame, self.bounds)) _map.frame = self.bounds;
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
        return;
    }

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

- (NSView *)view { return [PepperLocationMap new]; }
@end
