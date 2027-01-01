// Run in a logged-in macOS desktop session from apps/desktop/macos.
// xcrun clang -fobjc-arc -fmodules -framework AppKit -framework WebKit tests/BrowserConfirmationTest.m -o /tmp/pepper-confirm
#import "../macos/Pepper/Bridge/Browser.m"

static void waitForState(const char *state, BOOL (^ready)(void)) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:3];
    while (!ready()) {
        if (deadline.timeIntervalSinceNow <= 0) { fprintf(stderr, "Timed out waiting for %s\n", state); exit(1); }
        NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]
                                                inMode:NSDefaultRunLoopMode dequeue:YES];
        if (event) [NSApp sendEvent:event];
        [NSApp updateWindows];
    }
}

// Deliver only to this test app, including the sheet's key-repeat filter.
static void press(NSWindow *sheet, NSString *key, unsigned short code, BOOL repeat) {
    [NSApp postEvent:[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:sheet.windowNumber context:nil
        characters:key charactersIgnoringModifiers:key isARepeat:repeat keyCode:code] atStart:NO];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        [NSApp finishLaunching];
        NSWindow *parent = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 375, 550)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        [parent makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
        waitForState("test host activation", ^BOOL{ return NSApp.isActive; });
        for (NSNumber *code in @[@36, @53, @76, @48]) {
            unsigned short key = code.unsignedShortValue;
            fprintf(stderr, "Confirming with key code %d\n", key);
            [parent makeKeyWindow];
            waitForState("test window", ^BOOL{ return parent.isKeyWindow; });
            __block unsigned replies = 0;
            __block BOOL opened = NO;
            [PepperBrowser confirm:@"Open news.example?" address:@"https://news.example/article"
                inWindow:parent completion:^(BOOL confirmed) {
                    replies++;
                    opened = confirmed;
                }];
            waitForState("presentation", ^BOOL{ return parent.attachedSheet.isKeyWindow; });
            NSWindow *sheet = parent.attachedSheet;
            NSButton *button = (id)sheet.firstResponder;
            assert([button isKindOfClass:NSButton.class] && [button.title isEqual:@"Open"]);
            assert(sheet.defaultButtonCell == button.cell);
            press(sheet, @"\r", 36, YES);
            press(sheet, @"\003", 76, YES);
            press(sheet, @" ", 49, YES);
            if (key == 48) {
                [sheet selectNextKeyView:nil];
                assert([[(NSButton *)sheet.firstResponder title] isEqual:@"Cancel"]);
                press(sheet, @"\r", 36, NO);
            } else {
                press(sheet, key == 36 ? @"\r" : key == 76 ? @"\003" : @"\033", key, NO);
            }
            waitForState("dismissal", ^BOOL{ return replies && !parent.attachedSheet; });
            assert(replies == 1 && opened == (key == 36 || key == 76));
        }
    }
}
