#import "Browser.h"
#import <WebKit/WebKit.h>

// Check every hop, including subframes. Display the ASCII authority so
// Unicode lookalikes and page titles can't supply the site's identity.
static NSString *BrowserSite(NSURL *url) {
    NSString *scheme = url.scheme.lowercaseString;
    if (!([scheme isEqual:@"https"] || [scheme isEqual:@"http"]) ||
        !url.host.length || url.user || url.password || url.port.integerValue > 65535) return nil;
    NSString *absolute = url.absoluteString;
    if (![absolute.lowercaseString hasPrefix:[scheme stringByAppendingString:@"://"]]) return nil;
    NSString *authority = [[absolute substringFromIndex:scheme.length + 3]
        componentsSeparatedByCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@"/?#"]].firstObject;
    if (!authority.length || ![authority canBeConvertedToEncoding:NSASCIIStringEncoding] ||
        [authority rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"%\\@"]].location != NSNotFound) return nil;
    return [scheme isEqual:@"http"] ? [@"Not secure — " stringByAppendingString:authority] : authority;
}

// WebKit's standard contextual menu includes downloads and new windows.
// Only offer selection copying. Do not accept dragged files as uploads.
@interface BrowserPage : WKWebView
@end

@implementation BrowserPage
- (void)willOpenMenu:(NSMenu *)menu withEvent:(NSEvent *)event {
    [super willOpenMenu:menu withEvent:event];
    for (NSMenuItem *item in menu.itemArray) {
        if (item.action != @selector(copy:)) [menu removeItem:item];
    }
}
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender { return NSDragOperationNone; }
- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender { return NO; }
@end

@interface PepperBrowser () <WKUIDelegate, WKNavigationDelegate>
@end

@implementation PepperBrowser {
    WKWebView *_page;
    NSURL *_url;
    NSTextField *_site, *_error;
    NSButton *_back, *_forward, *_reload, *_copy, *_external, *_done;
    NSProgressIndicator *_progress;
    NSImageView *_warning;
}

+ (void)confirm:(NSString *)title address:(NSString *)address inWindow:(NSWindow *)parent
    completion:(void (^)(BOOL))completion {
    if (!NSApp.isActive || !parent.isKeyWindow || parent.attachedSheet) {
        completion(NO);
        return;
    }

    NSAlert *alert = [NSAlert new];
    alert.messageText = title;
    alert.informativeText = address;
    NSButton *open = [alert addButtonWithTitle:@"Open"];
    NSButton *cancel = [alert addButtonWithTitle:@"Cancel"];
    open.keyEquivalent = @"\r";
    cancel.keyEquivalent = @"\033";
    alert.window.initialFirstResponder = open;

    // The Return that activated a link may still be held when its sheet
    // appears. Only a fresh press should authorize opening the address.
    id monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
        if (event.window != alert.window) return event;
        BOOL enter = event.keyCode == 36 || event.keyCode == 76;
        if (event.isARepeat && (enter || event.keyCode == 49)) return nil;
        if (enter && alert.window.firstResponder == cancel) {
            [cancel performClick:nil];
            return nil;
        }
        return event;
    }];
    [alert beginSheetModalForWindow:parent completionHandler:^(NSModalResponse result) {
        [NSEvent removeMonitor:monitor];
        // AppKit detaches the sheet after calling this completion.
        dispatch_async(dispatch_get_main_queue(), ^{ completion(result == NSAlertFirstButtonReturn); });
    }];
    [alert.window makeFirstResponder:open];
}

+ (BOOL)open:(NSString *)address inWindow:(NSWindow *)parent onClose:(void (^)(void))onClose {
    NSURL *url = [NSURL URLWithString:address encodingInvalidCharacters:NO];
    if (!BrowserSite(url) || !NSApp.isActive || !parent.isVisible || parent.attachedSheet) return NO;
    // A confirmation sheet may already have detached while AppKit is
    // still returning key status. Never steal it from another window.
    if (!NSApp.keyWindow && parent.isMainWindow) [parent makeKeyWindow];
    if (!parent.isKeyWindow) return NO;
    NSRect bounds = parent.contentView.bounds;
    NSRect frame = NSMakeRect(0, 0, MIN(760, NSWidth(bounds)), MIN(840, NSHeight(bounds) - 32));
    PepperBrowser *viewer = [[self alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    viewer.contentMinSize = NSMakeSize(320, 260);
    viewer.releasedWhenClosed = NO;
    viewer.restorable = NO;
    viewer.tabbingMode = NSWindowTabbingModeDisallowed;
    [viewer prepare:url];
    [parent beginSheet:viewer completionHandler:^(NSModalResponse result) {
        [viewer finish];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (NSApp.isActive && parent.isVisible && !NSApp.keyWindow && !parent.attachedSheet) [parent makeKeyWindow];
        });
        onClose();
    }];
    [viewer makeFirstResponder:viewer->_page];
    return YES;
}

- (NSButton *)button:(NSString *)label symbol:(NSString *)symbol action:(SEL)action {
    NSImage *image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:label];
    NSButton *button = [NSButton buttonWithImage:image target:self action:action];
    button.bezelStyle = NSBezelStyleAccessoryBarAction;
    button.accessibilityLabel = label;
    button.toolTip = label;
    [self.contentView addSubview:button];
    return button;
}

- (void)prepare:(NSURL *)url {
    _url = url;
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.preferences.elementFullscreenEnabled = NO;
    config.preferences.tabFocusesLinks = YES;
    config.allowsAirPlayForMediaPlayback = NO;
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    _page = [[BrowserPage alloc] initWithFrame:NSZeroRect configuration:config];
    _page.navigationDelegate = self;
    _page.UIDelegate = self;
    _page.allowsBackForwardNavigationGestures = YES;
    [self.contentView addSubview:_page];

    _warning = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:@"exclamationmark.triangle.fill"
        accessibilityDescription:@"Not secure"]];
    _warning.contentTintColor = NSColor.systemOrangeColor;
    _warning.toolTip = @"Not secure";
    [self.contentView addSubview:_warning];
    _site = [NSTextField labelWithString:@""];
    _site.alignment = NSTextAlignmentCenter;
    _site.lineBreakMode = NSLineBreakByTruncatingHead;
    _site.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
    [self.contentView addSubview:_site];
    _back = [self button:@"Back" symbol:@"chevron.left" action:@selector(back:)];
    _forward = [self button:@"Forward" symbol:@"chevron.right" action:@selector(forward:)];
    _reload = [self button:@"Reload" symbol:@"arrow.clockwise" action:@selector(reload:)];
    _copy = [self button:@"Copy link" symbol:@"doc.on.doc" action:@selector(copyLink:)];
    _external = [self button:@"Open in browser" symbol:@"safari" action:@selector(openExternal:)];
    _done = [NSButton buttonWithTitle:@"Done" target:self action:@selector(performClose:)];
    _done.bezelStyle = NSBezelStyleAccessoryBarAction;
    [self.contentView addSubview:_done];

    _error = [NSTextField wrappingLabelWithString:@"This page couldn’t load.\nTry again or open it in your browser."];
    _error.alignment = NSTextAlignmentCenter;
    _error.hidden = YES;
    [self.contentView addSubview:_error];
    _progress = [NSProgressIndicator new];
    _progress.indeterminate = NO;
    _progress.maxValue = 1;
    _progress.controlSize = NSControlSizeSmall;
    [self.contentView addSubview:_progress];
    [self positionControls:nil];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(positionControls:)
        name:NSWindowDidResizeNotification object:self];
    for (NSString *key in [self observedKeys]) [_page addObserver:self forKeyPath:key options:0 context:NULL];
    [self updateControls];
    [_page loadRequest:[NSURLRequest requestWithURL:url]];
}

- (void)positionControls:(NSNotification *)notification {
    NSRect bounds = self.contentView.bounds;
    CGFloat width = NSWidth(bounds), height = NSHeight(bounds);
    BOOL compact = width < 510;
    CGFloat y = height - (compact ? 64 : 42);
    _back.frame = NSMakeRect(10, y + 7, 32, 28);
    _forward.frame = NSMakeRect(44, y + 7, 32, 28);
    _reload.frame = NSMakeRect(78, y + 7, 32, 28);
    _copy.frame = NSMakeRect(width - 142, y + 7, 32, 28);
    _external.frame = NSMakeRect(width - 108, y + 7, 32, 28);
    _done.frame = NSMakeRect(width - 70, y + 7, 60, 28);
    NSRect title = compact ? NSMakeRect(10, height - 27, width - 20, 18) : NSMakeRect(118, y + 12, width - 268, 18);
    CGFloat inset = _warning.hidden ? 0 : 21;
    CGFloat text = MIN(NSWidth(title) - inset, ceil(_site.intrinsicContentSize.width) + 4);
    CGFloat left = floor(NSMidX(title) - (text + inset) / 2);
    _warning.frame = NSMakeRect(left, NSMinY(title), 17, 17);
    _site.frame = NSMakeRect(left + inset, NSMinY(title), text, 18);
    _progress.frame = NSMakeRect(0, y - 2, width, 4);
    _page.frame = NSMakeRect(0, 0, width, y);
    _error.frame = NSMakeRect(12, y / 2 - 24, width - 24, 54);
}

- (NSArray *)observedKeys { return @[@"canGoBack", @"canGoForward", @"estimatedProgress", @"loading"]; }

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    if (object == _page) [self updateControls];
    else [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
}

- (void)updateControls {
    _back.enabled = _page.canGoBack;
    _forward.enabled = _page.canGoForward;
    if (![_site.toolTip isEqual:BrowserSite(_url)]) {
        _site.toolTip = _site.stringValue = BrowserSite(_url);
        _warning.hidden = [_url.scheme.lowercaseString isEqual:@"https"];
        [self positionControls:nil];
    }
    _progress.doubleValue = _page.estimatedProgress;
    _progress.hidden = !_page.loading;
}

- (void)finish {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    for (NSString *key in [self observedKeys]) [_page removeObserver:self forKeyPath:key];
    [_page stopLoading];
    [_page removeFromSuperview];
    _page = nil;
}

- (void)performClose:(id)sender { [self.sheetParent endSheet:self]; }
- (void)back:(id)sender { [_page goBack]; }
- (void)forward:(id)sender { [_page goForward]; }
- (void)reload:(id)sender {
    if (_error.hidden && _page.URL) [_page reload];
    else [_page loadRequest:[NSURLRequest requestWithURL:_url]];
}

- (NSURL *)currentURL {
    // Include anchors and History API changes only on the committed site.
    NSURL *current = _page.URL;
    return [BrowserSite(current) isEqual:BrowserSite(_url)] ? current : _url;
}

- (void)openExternal:(id)sender {
    if (![NSWorkspace.sharedWorkspace openURL:self.currentURL]) NSBeep();
}

- (void)copyLink:(id)sender {
    NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
    [pasteboard clearContents];
    [pasteboard setString:self.currentURL.absoluteString forType:NSPasteboardTypeString];
}

- (void)sendEvent:(NSEvent *)event {
    if (event.type == NSEventTypeKeyDown) {
        NSEventModifierFlags modifiers = event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl |
                                                               NSEventModifierFlagOption | NSEventModifierFlagShift);
        NSString *key = event.charactersIgnoringModifiers;
        if ((!modifiers && event.keyCode == 53) || (modifiers == NSEventModifierFlagCommand && [key isEqual:@"w"])) {
            if (!event.isARepeat) [self performClose:nil];
            return;
        }
        if (modifiers == NSEventModifierFlagCommand) {
            if ([key isEqual:@"["]) { [self back:nil]; return; }
            if ([key isEqual:@"]"]) { [self forward:nil]; return; }
            if ([key isEqual:@"r"]) { [self reload:nil]; return; }
        }
    }
    [super sendEvent:event];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    BOOL safe = BrowserSite(action.request.URL) && !action.shouldPerformDownload;
    // Don't turn a popup (including a scripted target="_blank" action)
    // into a top-level request outside the initiating frame's sandbox.
    decision(safe && action.targetFrame ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decision {
    NSHTTPURLResponse *http = (NSHTTPURLResponse *)response.response;
    BOOL safe = [http isKindOfClass:NSHTTPURLResponse.class] && BrowserSite(http.URL) && response.canShowMIMEType &&
        ![[[http valueForHTTPHeaderField:@"Content-Disposition"] lowercaseString] containsString:@"attachment"];
    decision(safe ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
    if (!safe && response.isForMainFrame && !webView.backForwardList.currentItem) [self showError];
}

- (void)webView:(WKWebView *)webView didReceiveAuthenticationChallenge:(NSURLAuthenticationChallenge *)challenge
    completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))completion {
    BOOL tls = [challenge.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust];
    completion(tls ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge, nil);
}

- (void)webView:(WKWebView *)webView requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
    initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type decisionHandler:(void (^)(WKPermissionDecision))decision {
    decision(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)webView requestGeolocationPermissionForOrigin:(WKSecurityOrigin *)origin
    initiatedByFrame:(WKFrameInfo *)frame decisionHandler:(void (^)(WKPermissionDecision))decision {
    decision(WKPermissionDecisionDeny);
}

- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
    if (!BrowserSite(webView.URL)) { [self showError]; return; }
    _url = webView.URL;
    _page.hidden = NO;
    _error.hidden = YES;
    [self updateControls];
}

- (void)showError {
    _page.hidden = YES;
    _error.hidden = NO;
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    // A failed follow-up keeps the last committed page and its origin.
    if (error.code != NSURLErrorCancelled && !webView.backForwardList.currentItem) [self showError];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error.code != NSURLErrorCancelled) [self showError];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { [self showError]; }
@end
