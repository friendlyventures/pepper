// From apps/desktop/macos:
// xcrun clang -fobjc-arc -fmodules -framework AppKit -framework WebKit tests/BrowserTest.m -o /tmp/pepper-browser-test
#import "../macos/Pepper/Bridge/Browser.m"

// Redirects and follow-up links don't pass through Pepper's JS link scanner.
@interface Followup : NSObject
@property(nonatomic) NSURLRequest *request;
@property(nonatomic) NSObject *targetFrame;
@property(nonatomic) BOOL shouldPerformDownload;
@end
@implementation Followup
@end

static BOOL allowed(PepperBrowser *reader, NSString *link, BOOL popup, BOOL download) {
    Followup *step = [Followup new];
    step.request = [NSURLRequest requestWithURL:[NSURL URLWithString:link]];
    step.targetFrame = popup ? nil : [NSObject new];
    step.shouldPerformDownload = download;
    __block NSUInteger replies = 0;
    __block BOOL result;
    [reader webView:(id)[NSObject new] decidePolicyForNavigationAction:(id)step decisionHandler:^(WKNavigationActionPolicy policy) {
        replies++;
        result = policy == WKNavigationActionPolicyAllow;
    }];
    assert(replies == 1);
    return result;
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        PepperBrowser *reader = [[PepperBrowser alloc] initWithContentRect:NSMakeRect(0, 0, 320, 360)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
        NSString *article = @"https://news.example:8443/path?next=evil.example#private";
        assert([BrowserSite([NSURL URLWithString:article]) isEqual:@"news.example:8443"]);
        assert(allowed(reader, article, NO, NO));
        assert(!allowed(reader, article, YES, NO));
        assert(!allowed(reader, article, NO, YES));
        for (NSString *url in @[@"pepper://pair", @"file:///article", @"javascript:void(0)", @"data:text/html,article",
                                @"https://news.example@other.example", @"https://@news.example", @"https://news%2F.example"]) {
            assert(!allowed(reader, url, NO, NO));
        }
        __block BOOL denied = NO;
        id context = [NSObject new];
        [reader webView:context requestMediaCapturePermissionForOrigin:context initiatedByFrame:context
                   type:WKMediaCaptureTypeCameraAndMicrophone decisionHandler:^(WKPermissionDecision decision) {
            denied = decision == WKPermissionDecisionDeny;
        }];
        assert(denied);
    }
}
